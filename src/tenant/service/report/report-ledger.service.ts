import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, In, IsNull } from 'typeorm';
import { DocumentTemplateDocumentType } from 'src/master-db/entities/document-template-item.entity';
import { ChartOfAccount } from 'src/tenant-db/entities/chart-of-account.entity';
import { Business } from 'src/tenant-db/entities/business.entity';
import {
  AccountTransactionReferenceType,
  Transaction,
} from 'src/tenant-db/entities/transaction.entity';
import {
  computeBalanceMovement,
  getAccountBalanceNature,
} from 'src/tenant-db/helpers/transaction-balance.helper';
import { ActivityLogService } from '../activity-log.service';
import {
  assertBusinessId,
  endOfDay,
  paginateItems,
  parseDateRange,
  roundAmount,
  startOfDay,
} from './report-query.helper';
import {
  PdfLogoService,
  PdfRendererService,
  safePdfFilenamePart,
} from 'src/common/pdf';
import { DocumentTemplateRendererService } from '../document-template-renderer.service';

type PeriodMovementRow = {
  chartOfAccountId: string;
  debitTotal: string;
  creditTotal: string;
};

type BalanceAsOfRow = {
  chartOfAccountId: string;
  currentBalance: string;
};

@Injectable()
export class ReportLedgerService {
  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly pdfRendererService: PdfRendererService,
    private readonly pdfLogoService: PdfLogoService,
    private readonly documentTemplateRendererService: DocumentTemplateRendererService,
  ) {}

  async generateGeneralLedgerPdf(
    tenantDb: DataSource,
    businessId: string | undefined,
    accountId: string,
    actorUserId: string,
    startDate?: string,
    endDate?: string,
    tenantId?: string,
    clientIp?: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const scopedBusinessId = assertBusinessId(businessId);
    const [ledger, business] = await Promise.all([
      this.getGeneralLedger(
        tenantDb,
        scopedBusinessId,
        { chartOfAccountId: accountId, startDate, endDate, page: 1, limit: 100 },
        actorUserId,
      ),
      tenantDb.getRepository(Business).findOne({
        where: { id: scopedBusinessId },
      }),
    ]);

    if (!business) {
      throw new NotFoundException('Business not found');
    }

    const logoDataUri = await this.pdfLogoService.fetchLogoDataUri(business.logo);
    const companyInfo = {
      name: business.name,
      legalName: business.legalName,
      address: business.address,
      phone: business.phone,
      mobile: business.phone,
      supportPhone: business.customerSupportNumber,
      currency: business.currency,
      logo: logoDataUri,
    };
    const templateLedger = {
      ...ledger,
      totalDebit: ledger.totals.periodDebit,
      totalCredit: ledger.totals.periodCredit,
      closingBalance: ledger.closingBalance,
    };
    const html = await this.documentTemplateRendererService.render(
      tenantDb,
      scopedBusinessId,
      DocumentTemplateDocumentType.GENERAL_LEDGER,
      {
        ledger: templateLedger,
        entries: ledger.entries,
        transactions: ledger.entries,
        ledgerEntries: ledger.entries,
        companyInfo,
      },
      tenantId,
      clientIp,
      actorUserId,
    );
    const buffer = await this.pdfRendererService.renderHtmlToPdf({
      html,
      enforceSinglePage: false,
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'GENERAL_LEDGER_PDF_DOWNLOADED',
      description: `General ledger PDF downloaded for ${ledger.account.code}`,
      metadata: { chartOfAccountId: accountId },
    });

    return {
      buffer,
      filename: `General Ledger ${safePdfFilenamePart(ledger.account.code)}.pdf`,
    };
  }

  async getGeneralLedger(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: {
      chartOfAccountId: string;
      startDate?: string;
      endDate?: string;
      page?: number;
      limit?: number;
    },
    actorUserId: string,
  ) {
    const scopedBusinessId = assertBusinessId(businessId);
    const { startDate, endDate } = parseDateRange(
      options.startDate,
      options.endDate,
    );

    const account = await tenantDb.getRepository(ChartOfAccount).findOne({
      where: {
        id: options.chartOfAccountId,
        businessId: scopedBusinessId,
        deletedAt: IsNull(),
      },
    });

    if (!account) {
      throw new NotFoundException('Chart of account not found');
    }

    const nature = getAccountBalanceNature(account);
    const openingBalance = await this.getBalanceAsOf(
      tenantDb,
      scopedBusinessId,
      account.id,
      startDate ? this.dayBefore(startDate) : undefined,
      account,
    );

    const entriesQb = tenantDb
      .getRepository(Transaction)
      .createQueryBuilder('tx')
      .where('tx.businessId = :businessId', { businessId: scopedBusinessId })
      .andWhere('tx.chartOfAccountId = :chartOfAccountId', {
        chartOfAccountId: account.id,
      });

    if (startDate) {
      entriesQb.andWhere('tx.transactionDate >= :startDate', {
        startDate: startOfDay(startDate),
      });
    }
    if (endDate) {
      entriesQb.andWhere('tx.transactionDate <= :endDate', {
        endDate: endOfDay(endDate),
      });
    }

    const entries = await entriesQb
      .orderBy('tx.transactionDate', 'ASC')
      .addOrderBy('tx.createdAt', 'ASC')
      .addOrderBy('tx.id', 'ASC')
      .getMany();

    let runningBalance = openingBalance;
    const lines = entries.map((entry) => {
      const debit = Number(entry.debitAmount ?? 0);
      const credit = Number(entry.creditAmount ?? 0);
      const movement = computeBalanceMovement(nature, debit, credit);
      runningBalance = roundAmount(runningBalance + movement);

      return {
        id: entry.id,
        transactionDate: entry.transactionDate,
        referenceType: entry.referenceType,
        referenceId: entry.referenceId,
        description: entry.description,
        debitAmount: debit > 0 ? roundAmount(debit) : null,
        creditAmount: credit > 0 ? roundAmount(credit) : null,
        movement: roundAmount(movement),
        balance: runningBalance,
      };
    });

    const periodDebit = roundAmount(
      lines.reduce((sum, line) => sum + (line.debitAmount ?? 0), 0),
    );
    const periodCredit = roundAmount(
      lines.reduce((sum, line) => sum + (line.creditAmount ?? 0), 0),
    );

    const { items: pagedEntries, meta } = paginateItems(
      lines,
      options.page,
      options.limit,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'GENERAL_LEDGER_REPORT_VIEWED',
      description: 'General ledger report viewed',
      metadata: {
        chartOfAccountId: account.id,
        accountCode: account.code,
        entryCount: meta.total,
      },
    });

    return {
      account: {
        id: account.id,
        code: account.code,
        name: account.name,
        accountKind: account.accountKind,
        balanceNature: nature,
      },
      period: {
        startDate: options.startDate ?? null,
        endDate: options.endDate ?? null,
      },
      openingBalance,
      closingBalance: runningBalance,
      totals: { periodDebit, periodCredit },
      entries: pagedEntries,
      meta,
    };
  }

  async getTrialBalance(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: {
      startDate?: string;
      endDate?: string;
      asOfDate?: string;
      page?: number;
      limit?: number;
    },
    actorUserId: string,
  ) {
    const scopedBusinessId = assertBusinessId(businessId);
    const { startDate, endDate } = parseDateRange(
      options.startDate,
      options.endDate,
    );
    const asOfDate = options.asOfDate
      ? parseDateRange(undefined, options.asOfDate).endDate
      : endDate;

    if (!startDate && !asOfDate) {
      throw new BadRequestException(
        'Provide startDate/endDate or asOfDate for trial balance',
      );
    }

    const periodStart = startDate ?? startOfDay(new Date(0));
    const periodEnd = asOfDate ?? endDate ?? new Date();

    const accounts = await tenantDb.getRepository(ChartOfAccount).find({
      where: {
        businessId: scopedBusinessId,
        isPostable: true,
        deletedAt: IsNull(),
      },
      order: { code: 'ASC' },
    });

    if (accounts.length === 0) {
      const emptyMeta = paginateItems([], options.page, options.limit).meta;
      return {
        period: {
          startDate: options.startDate ?? null,
          endDate: options.endDate ?? options.asOfDate ?? null,
        },
        rows: [],
        totals: {
          openingDebit: 0,
          openingCredit: 0,
          periodDebit: 0,
          periodCredit: 0,
          closingDebit: 0,
          closingCredit: 0,
        },
        meta: emptyMeta,
      };
    }

    const accountIds = accounts.map((account) => account.id);
    const openingBalances = await this.getBalancesAsOfMap(
      tenantDb,
      scopedBusinessId,
      accountIds,
      this.dayBefore(periodStart),
    );
    const closingBalances = await this.getBalancesAsOfMap(
      tenantDb,
      scopedBusinessId,
      accountIds,
      periodEnd,
    );

    const movementRows = await tenantDb
      .getRepository(Transaction)
      .createQueryBuilder('tx')
      .select('tx.chartOfAccountId', 'chartOfAccountId')
      .addSelect('COALESCE(SUM(tx.debitAmount), 0)', 'debitTotal')
      .addSelect('COALESCE(SUM(tx.creditAmount), 0)', 'creditTotal')
      .where('tx.businessId = :businessId', { businessId: scopedBusinessId })
      .andWhere('tx.chartOfAccountId IN (:...accountIds)', { accountIds })
      .andWhere('tx.transactionDate >= :periodStart', {
        periodStart: startOfDay(periodStart),
      })
      .andWhere('tx.transactionDate <= :periodEnd', {
        periodEnd: endOfDay(periodEnd),
      })
      .groupBy('tx.chartOfAccountId')
      .getRawMany<PeriodMovementRow>();

    const movementByAccount = new Map(
      movementRows.map((row) => [
        row.chartOfAccountId,
        {
          debit: roundAmount(Number(row.debitTotal ?? 0)),
          credit: roundAmount(Number(row.creditTotal ?? 0)),
        },
      ]),
    );

    const rows = accounts
      .map((account) => {
        const nature = getAccountBalanceNature(account);
        const opening = openingBalances.get(account.id) ?? 0;
        const closing = closingBalances.get(account.id) ?? 0;
        const movement = movementByAccount.get(account.id) ?? {
          debit: 0,
          credit: 0,
        };

        const hasActivity =
          opening !== 0 ||
          closing !== 0 ||
          movement.debit !== 0 ||
          movement.credit !== 0;

        if (!hasActivity) {
          return null;
        }

        return {
          chartOfAccountId: account.id,
          accountCode: account.code,
          accountName: account.name,
          accountKind: account.accountKind,
          balanceNature: nature,
          openingBalance: opening,
          periodDebit: movement.debit,
          periodCredit: movement.credit,
          closingBalance: closing,
        };
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row));

    const totals = rows.reduce(
      (sum, row) => {
        const nature = row.balanceNature;
        const openingSide = this.balanceToTrialSide(row.openingBalance, nature);
        const closingSide = this.balanceToTrialSide(row.closingBalance, nature);
        sum.openingDebit = roundAmount(sum.openingDebit + openingSide.debit);
        sum.openingCredit = roundAmount(sum.openingCredit + openingSide.credit);
        sum.periodDebit = roundAmount(sum.periodDebit + row.periodDebit);
        sum.periodCredit = roundAmount(sum.periodCredit + row.periodCredit);
        sum.closingDebit = roundAmount(sum.closingDebit + closingSide.debit);
        sum.closingCredit = roundAmount(
          sum.closingCredit + closingSide.credit,
        );
        return sum;
      },
      {
        openingDebit: 0,
        openingCredit: 0,
        periodDebit: 0,
        periodCredit: 0,
        closingDebit: 0,
        closingCredit: 0,
      },
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'TRIAL_BALANCE_REPORT_VIEWED',
      description: 'Trial balance report viewed',
      metadata: { rowCount: rows.length, ...totals },
    });

    const { items: pagedRows, meta } = paginateItems(
      rows,
      options.page,
      options.limit,
    );

    return {
      period: {
        startDate: options.startDate ?? null,
        endDate: options.endDate ?? options.asOfDate ?? null,
      },
      rows: pagedRows,
      totals,
      meta,
    };
  }

  private balanceToTrialSide(
    signedBalance: number,
    nature: ReturnType<typeof getAccountBalanceNature>,
  ): { debit: number; credit: number } {
    if (signedBalance === 0) {
      return { debit: 0, credit: 0 };
    }

    const isDebitBalance =
      (nature === 'DEBIT' && signedBalance > 0) ||
      (nature === 'CREDIT' && signedBalance < 0);

    const amount = roundAmount(Math.abs(signedBalance));
    return isDebitBalance
      ? { debit: amount, credit: 0 }
      : { debit: 0, credit: amount };
  }

  private dayBefore(date: Date): Date {
    const prior = new Date(date);
    prior.setDate(prior.getDate() - 1);
    return endOfDay(prior);
  }

  private async getBalanceAsOf(
    tenantDb: DataSource,
    businessId: string,
    chartOfAccountId: string,
    asOfDate: Date | undefined,
    account: ChartOfAccount,
  ): Promise<number> {
    const map = await this.getBalancesAsOfMap(
      tenantDb,
      businessId,
      [chartOfAccountId],
      asOfDate,
      account,
    );
    return map.get(chartOfAccountId) ?? 0;
  }

  private async getBalancesAsOfMap(
    tenantDb: DataSource,
    businessId: string,
    accountIds: string[],
    asOfDate?: Date,
    singleAccount?: ChartOfAccount,
  ): Promise<Map<string, number>> {
    if (accountIds.length === 0) {
      return new Map();
    }

    const accounts =
      singleAccount !== undefined
        ? [singleAccount]
        : await tenantDb.getRepository(ChartOfAccount).find({
            where: {
              id: In(accountIds),
              businessId,
              deletedAt: IsNull(),
            },
          });

    const accountById = new Map(accounts.map((account) => [account.id, account]));
    const result = new Map<string, number>();

    if (!asOfDate) {
      for (const accountId of accountIds) {
        const account = accountById.get(accountId);
        if (!account) {
          continue;
        }
        const openingTx = await tenantDb.getRepository(Transaction).find({
          where: {
            businessId,
            chartOfAccountId: accountId,
            referenceType: AccountTransactionReferenceType.OPENING_BALANCE,
          },
        });
        let balance = 0;
        for (const tx of openingTx) {
          balance = roundAmount(
            balance +
              computeBalanceMovement(
                getAccountBalanceNature(account),
                Number(tx.debitAmount ?? 0),
                Number(tx.creditAmount ?? 0),
              ),
          );
        }
        result.set(accountId, balance);
      }
      return result;
    }

    const qb = tenantDb
      .getRepository(Transaction)
      .createQueryBuilder('tx')
      .distinctOn(['tx.chartOfAccountId'])
      .select('tx.chartOfAccountId', 'chartOfAccountId')
      .addSelect('tx.currentBalance', 'currentBalance')
      .where('tx.businessId = :businessId', { businessId })
      .andWhere('tx.chartOfAccountId IN (:...accountIds)', { accountIds })
      .andWhere('tx.transactionDate <= :asOfDate', { asOfDate: endOfDay(asOfDate) })
      .orderBy('tx.chartOfAccountId', 'ASC')
      .addOrderBy('tx.transactionDate', 'DESC')
      .addOrderBy('tx.createdAt', 'DESC')
      .addOrderBy('tx.id', 'DESC');

    const rows = await qb.getRawMany<BalanceAsOfRow>();
    for (const row of rows) {
      result.set(row.chartOfAccountId, roundAmount(Number(row.currentBalance ?? 0)));
    }

    for (const accountId of accountIds) {
      if (!result.has(accountId)) {
        result.set(accountId, 0);
      }
    }

    return result;
  }
}
