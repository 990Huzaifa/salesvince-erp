import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Brackets, DataSource, In } from 'typeorm';
import { ActivityLogService } from './activity-log.service';
import { CreateCommitteeDto } from '../dto/committee/create-committee.dto';
import { UpdateCommitteeDto } from '../dto/committee/update-committee.dto';
import { UpdateCommitteeStatusDto } from '../dto/committee/update-committee-status.dto';
import {
  Committee,
  CommitteeFrequency,
  CommitteeStatus,
} from 'src/tenant-db/entities/committee.entity';
import { CommitteeInstalment } from 'src/tenant-db/entities/committee-instalment.entity';
import { CommitteePaymentVoucher } from 'src/tenant-db/entities/committee-payment-voucher.entity';
import { CommitteeReceiptVoucher } from 'src/tenant-db/entities/committee-receipt-voucher.entity';
import {
  AccountTransactionReferenceType,
  Transaction,
} from 'src/tenant-db/entities/transaction.entity';
import {
  createChartOfAccountForCommittee,
  syncCommitteeChartOfAccountName,
} from 'src/tenant-db/helpers/committee-chart-of-account.helper';
import {
  parseDateRange,
  paginateItems,
} from './report/report-query.helper';

const COMMITTEE_NUMBER_PREFIX = 'COM';

@Injectable()
export class CommitteeService {
  constructor(private readonly activityLogService: ActivityLogService) {}

  private assertBusinessId(businessId?: string): string {
    if (!businessId) {
      throw new BadRequestException('Business context is required');
    }
    return businessId;
  }

  private parseDate(value: string, field: string): Date {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(`Invalid ${field}`);
    }
    return date;
  }

  private validateDateRange(
    startDate: Date,
    expectedEndDate: Date | null,
  ): void {
    if (expectedEndDate && startDate > expectedEndDate) {
      throw new BadRequestException(
        'startDate must be on or before expectedEndDate',
      );
    }
  }

  private roundAmount(value: number): number {
    return Math.round(value * 100) / 100;
  }

  /**
   * Same calendar day as `base`, shifted by `monthsToAdd`.
   * Clamps to month-end when the day does not exist (e.g. Jan 31 → Feb 28).
   */
  private addMonthsKeepingDay(base: Date, monthsToAdd: number): Date {
    const year = base.getUTCFullYear();
    const month = base.getUTCMonth();
    const day = base.getUTCDate();

    const cursor = new Date(Date.UTC(year, month + monthsToAdd, 1));
    const lastDayOfMonth = new Date(
      Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0),
    ).getUTCDate();
    const clampedDay = Math.min(day, lastDayOfMonth);

    return new Date(
      Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), clampedDay),
    );
  }

  private buildAutoInstalments(
    committeeId: string,
    startDate: Date,
    totalMembers: number,
    committeeAmount: number,
  ): Partial<CommitteeInstalment>[] {
    const months = Math.max(1, Math.floor(totalMembers));
    const equalAmount = this.roundAmount(committeeAmount / months);
    let allocated = 0;

    return Array.from({ length: months }, (_, index) => {
      const isLast = index === months - 1;
      const instalmentAmount = isLast
        ? this.roundAmount(committeeAmount - allocated)
        : equalAmount;
      if (!isLast) {
        allocated = this.roundAmount(allocated + instalmentAmount);
      }

      const instalmentDate = this.addMonthsKeepingDay(startDate, index);

      return {
        committeeId,
        instalmentMonth: instalmentDate,
        dueDate: instalmentDate,
        instalmentAmount,
        profit: instalmentAmount,
        remarks: null,
      };
    });
  }

  private async generateCommitteeNumber(tenantDb: DataSource): Promise<string> {
    const last = await tenantDb
      .getRepository(Committee)
      .createQueryBuilder('committee')
      .withDeleted()
      .where('committee.committeeNumber LIKE :prefix', {
        prefix: `${COMMITTEE_NUMBER_PREFIX}-%`,
      })
      .orderBy('committee.committeeNumber', 'DESC')
      .getOne();

    let next = 1;
    if (last) {
      const suffix = last.committeeNumber.replace(
        `${COMMITTEE_NUMBER_PREFIX}-`,
        '',
      );
      next = (parseInt(suffix, 10) || 0) + 1;
    }

    return `${COMMITTEE_NUMBER_PREFIX}-${String(next).padStart(5, '0')}`;
  }

  private async resolveCommitteeNumber(tenantDb: DataSource): Promise<string> {
    const resolved = await this.generateCommitteeNumber(tenantDb);

    const existing = await tenantDb
      .getRepository(Committee)
      .createQueryBuilder('committee')
      .withDeleted()
      .where('committee.committeeNumber = :committeeNumber', {
        committeeNumber: resolved,
      })
      .getOne();

    if (existing) {
      throw new ConflictException(
        'Committee with this committee number already exists',
      );
    }

    return resolved;
  }

  mapCommittee(committee: Committee) {
    return {
      id: committee.id,
      businessId: committee.businessId,
      committeeNumber: committee.committeeNumber,
      committeeName: committee.committeeName,
      committeeAmount: Number(committee.committeeAmount),
      organizerName: committee.organizerName,
      totalMembers: committee.totalMembers,
      frequency: committee.frequency,
      startDate: committee.startDate,
      expectedEndDate: committee.expectedEndDate,
      description: committee.description,
      committeeAccId: committee.committeeAccId,
      committeeAcc: committee.committeeAcc
        ? {
            id: committee.committeeAcc.id,
            code: committee.committeeAcc.code,
            name: committee.committeeAcc.name,
          }
        : null,
      status: committee.status,
      createdAt: committee.createdAt,
      updatedAt: committee.updatedAt,
    };
  }

  private committeeQueryForBusiness(tenantDb: DataSource, businessId: string) {
    return tenantDb
      .getRepository(Committee)
      .createQueryBuilder('committee')
      .where('committee.businessId = :businessId', { businessId })
      .andWhere('committee.deletedAt IS NULL');
  }

  async findCommitteeForBusiness(
    tenantDb: DataSource,
    businessId: string,
    committeeId: string,
  ): Promise<Committee> {
    const committee = await this.committeeQueryForBusiness(tenantDb, businessId)
      .leftJoinAndSelect('committee.committeeAcc', 'committeeAcc')
      .andWhere('committee.id = :committeeId', { committeeId })
      .getOne();

    if (!committee) {
      throw new NotFoundException('Committee not found');
    }

    return committee;
  }

  private assertEditable(committee: Committee): void {
    if (
      committee.status === CommitteeStatus.COMPLETED ||
      committee.status === CommitteeStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Completed or cancelled committees cannot be edited',
      );
    }
  }

  private assertAllowedStatusTransition(
    currentStatus: CommitteeStatus,
    nextStatus: CommitteeStatus,
  ): void {
    if (currentStatus === nextStatus) {
      throw new BadRequestException(`Committee is already ${nextStatus}`);
    }

    const transitions: Record<CommitteeStatus, CommitteeStatus[]> = {
      [CommitteeStatus.DRAFT]: [
        CommitteeStatus.ACTIVE,
        CommitteeStatus.CANCELLED,
      ],
      [CommitteeStatus.ACTIVE]: [
        CommitteeStatus.PAYOUT_RECEIVED,
        CommitteeStatus.SETTLEMENT_PENDING,
        CommitteeStatus.COMPLETED,
        CommitteeStatus.CANCELLED,
      ],
      [CommitteeStatus.PAYOUT_RECEIVED]: [
        CommitteeStatus.SETTLEMENT_PENDING,
        CommitteeStatus.COMPLETED,
        CommitteeStatus.CANCELLED,
      ],
      [CommitteeStatus.SETTLEMENT_PENDING]: [
        CommitteeStatus.COMPLETED,
        CommitteeStatus.CANCELLED,
      ],
      [CommitteeStatus.COMPLETED]: [],
      [CommitteeStatus.CANCELLED]: [],
    };

    if (!transitions[currentStatus].includes(nextStatus)) {
      throw new BadRequestException(
        `Status transition not allowed: ${currentStatus} -> ${nextStatus}`,
      );
    }
  }

  async create(
    tenantDb: DataSource,
    businessId: string | undefined,
    dto: CreateCommitteeDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const startDate = this.parseDate(dto.startDate, 'startDate');
    const expectedEndDate = dto.expectedEndDate
      ? this.parseDate(dto.expectedEndDate, 'expectedEndDate')
      : null;
    this.validateDateRange(startDate, expectedEndDate);

    const committeeNumber = await this.resolveCommitteeNumber(tenantDb);
    const committeeName = dto.committeeName.trim();

    const totalMembers = Math.floor(Number(dto.totalMembers));
    const committeeAmount = this.roundAmount(Number(dto.committeeAmount));

    const { created, instalments } = await tenantDb.transaction(
      async (manager) => {
        const account = await createChartOfAccountForCommittee(manager, {
          businessId: scopedBusinessId,
          committeeName,
          committeeNumber,
        });

        const createdCommittee = await manager.getRepository(Committee).save(
          manager.getRepository(Committee).create({
            businessId: scopedBusinessId,
            committeeNumber,
            committeeName,
            committeeAmount,
            organizerName: dto.organizerName?.trim() || null,
            totalMembers,
            frequency: dto.frequency ?? CommitteeFrequency.MONTHLY,
            startDate,
            expectedEndDate,
            description: dto.description?.trim() || null,
            committeeAccId: account.id,
            status: CommitteeStatus.DRAFT,
          }),
        );

        const instalmentRows = this.buildAutoInstalments(
          createdCommittee.id,
          startDate,
          totalMembers,
          committeeAmount,
        );

        const createdInstalments = await manager
          .getRepository(CommitteeInstalment)
          .save(
            instalmentRows.map((row) =>
              manager.getRepository(CommitteeInstalment).create(row),
            ),
          );

        return {
          created: createdCommittee,
          instalments: createdInstalments,
        };
      },
    );

    const loaded = await this.findCommitteeForBusiness(
      tenantDb,
      scopedBusinessId,
      created.id,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_CREATED',
      description: `Committee ${loaded.committeeNumber} created with ${instalments.length} instalments`,
      metadata: {
        committeeId: loaded.id,
        committeeNumber: loaded.committeeNumber,
        committeeAccId: loaded.committeeAccId,
        instalmentCount: instalments.length,
      },
    });

    return {
      data: {
        ...this.mapCommittee(loaded),
        instalments: instalments
          .slice()
          .sort(
            (a, b) =>
              new Date(a.instalmentMonth).getTime() -
              new Date(b.instalmentMonth).getTime(),
          )
          .map((instalment) => ({
            id: instalment.id,
            committeeId: instalment.committeeId,
            instalmentMonth: instalment.instalmentMonth,
            dueDate: instalment.dueDate,
            instalmentAmount: Number(instalment.instalmentAmount),
            paidAmount: 0,
            profit: Number(instalment.profit ?? instalment.instalmentAmount),
            paymentStatus: 'UNPAID' as const,
            remarks: instalment.remarks,
            createdAt: instalment.createdAt,
            updatedAt: instalment.updatedAt,
          })),
      },
    };
  }

  async list(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: {
      page: number;
      limit: number;
      search?: string;
      status?: CommitteeStatus;
    },
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const page = Math.max(1, options.page || 1);
    const limit = Math.max(1, options.limit || 10);
    const skip = (page - 1) * limit;

    const qb = this.committeeQueryForBusiness(tenantDb, scopedBusinessId)
      .leftJoinAndSelect('committee.committeeAcc', 'committeeAcc');

    if (options.status) {
      qb.andWhere('committee.status = :status', { status: options.status });
    }

    if (options.search?.trim()) {
      const search = `%${options.search.trim()}%`;
      qb.andWhere(
        new Brackets((sub) => {
          sub
            .where('committee.committeeName ILIKE :search', { search })
            .orWhere('committee.committeeNumber ILIKE :search', { search })
            .orWhere('committee.organizerName ILIKE :search', { search })
            .orWhere('committeeAcc.name ILIKE :search', { search });
        }),
      );
    }

    const [committees, total] = await qb
      .orderBy('committee.createdAt', 'DESC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_LISTED',
      description: 'Committees listed',
      metadata: { total, page, limit },
    });

    return {
      data: committees.map((committee) => this.mapCommittee(committee)),
      meta: { total, page, limit },
    };
  }

  async view(
    tenantDb: DataSource,
    businessId: string | undefined,
    committeeId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const committee = await this.findCommitteeForBusiness(
      tenantDb,
      scopedBusinessId,
      committeeId,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_VIEWED',
      description: `Committee ${committee.committeeNumber} viewed`,
      metadata: {
        committeeId: committee.id,
        committeeNumber: committee.committeeNumber,
      },
    });

    return { data: this.mapCommittee(committee) };
  }

  async edit(
    tenantDb: DataSource,
    businessId: string | undefined,
    committeeId: string,
    dto: UpdateCommitteeDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const committee = await this.findCommitteeForBusiness(
      tenantDb,
      scopedBusinessId,
      committeeId,
    );
    this.assertEditable(committee);

    if (dto.committeeName !== undefined) {
      committee.committeeName = dto.committeeName.trim();
    }

    if (dto.committeeAmount !== undefined) {
      committee.committeeAmount = this.roundAmount(Number(dto.committeeAmount));
    }

    if (dto.organizerName !== undefined) {
      committee.organizerName = dto.organizerName?.trim() || null;
    }

    if (dto.totalMembers !== undefined) {
      committee.totalMembers = Math.floor(Number(dto.totalMembers));
    }

    if (dto.frequency !== undefined) {
      committee.frequency = dto.frequency;
    }

    const startDate =
      dto.startDate !== undefined
        ? this.parseDate(dto.startDate, 'startDate')
        : committee.startDate;
    const expectedEndDate =
      dto.expectedEndDate !== undefined
        ? dto.expectedEndDate
          ? this.parseDate(dto.expectedEndDate, 'expectedEndDate')
          : null
        : committee.expectedEndDate;
    this.validateDateRange(startDate, expectedEndDate);
    committee.startDate = startDate;
    committee.expectedEndDate = expectedEndDate;

    if (dto.description !== undefined) {
      committee.description = dto.description?.trim() || null;
    }

    const nameChanged = dto.committeeName !== undefined;

    const updated = await tenantDb.transaction(async (manager) => {
      const saved = await manager.getRepository(Committee).save(committee);
      if (nameChanged) {
        await syncCommitteeChartOfAccountName(manager, saved);
      }
      return saved;
    });

    const loaded = await this.findCommitteeForBusiness(
      tenantDb,
      scopedBusinessId,
      updated.id,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_UPDATED',
      description: `Committee ${loaded.committeeNumber} updated`,
      metadata: {
        committeeId: loaded.id,
        committeeNumber: loaded.committeeNumber,
      },
    });

    return { data: this.mapCommittee(loaded) };
  }

  async updateStatus(
    tenantDb: DataSource,
    businessId: string | undefined,
    committeeId: string,
    dto: UpdateCommitteeStatusDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const committee = await this.findCommitteeForBusiness(
      tenantDb,
      scopedBusinessId,
      committeeId,
    );

    this.assertAllowedStatusTransition(committee.status, dto.status);
    committee.status = dto.status;
    await tenantDb.getRepository(Committee).save(committee);

    const loaded = await this.findCommitteeForBusiness(
      tenantDb,
      scopedBusinessId,
      committee.id,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_STATUS_CHANGED',
      description: `Committee ${loaded.committeeNumber} status changed to ${loaded.status}`,
      metadata: {
        committeeId: loaded.id,
        committeeNumber: loaded.committeeNumber,
        status: loaded.status,
      },
    });

    return { data: this.mapCommittee(loaded) };
  }

  async getLedger(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: {
      committeeId?: string;
      startDate?: string;
      endDate?: string;
      search?: string;
      page?: number;
      limit?: number;
    },
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);

    let committee: Committee | null = null;
    let accountIds: string[] = [];

    if (options.committeeId) {
      committee = await this.findCommitteeForBusiness(
        tenantDb,
        scopedBusinessId,
        options.committeeId,
      );
      accountIds = [committee.committeeAccId];
    } else {
      const committees = await this.committeeQueryForBusiness(
        tenantDb,
        scopedBusinessId,
      )
        .select(['committee.id', 'committee.committeeAccId'])
        .getMany();
      accountIds = [
        ...new Set(committees.map((row) => row.committeeAccId).filter(Boolean)),
      ];
    }

    const { startDate, endDate } = parseDateRange(
      options.startDate,
      options.endDate,
    );

    const txRepo = tenantDb.getRepository(Transaction);
    let openingBalance = 0;

    if (!accountIds.length) {
      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: actorUserId,
        businessId: scopedBusinessId,
        action: 'COMMITTEE_LEDGER_VIEWED',
        description: 'Committee ledger viewed (no committees)',
        metadata: {
          committeeId: options.committeeId ?? null,
          startDate: options.startDate ?? null,
          endDate: options.endDate ?? null,
          entryCount: 0,
        },
      });

      return {
        committee: null,
        account: null,
        period: {
          startDate: options.startDate ?? null,
          endDate: options.endDate ?? null,
        },
        openingBalance: 0,
        totalDebit: 0,
        totalCredit: 0,
        closingBalance: 0,
        entries: [],
        meta: { total: 0, page: options.page ?? 1, limit: options.limit ?? 20 },
      };
    }

    if (startDate) {
      if (committee) {
        const priorEntry = await txRepo
          .createQueryBuilder('t')
          .where('t.businessId = :businessId', { businessId: scopedBusinessId })
          .andWhere('t.chartOfAccountId = :chartOfAccountId', {
            chartOfAccountId: committee.committeeAccId,
          })
          .andWhere('t.transactionDate < :startDate', { startDate })
          .orderBy('t.transactionDate', 'DESC')
          .addOrderBy('t.createdAt', 'DESC')
          .addOrderBy('t.id', 'DESC')
          .getOne();

        openingBalance = priorEntry
          ? this.roundAmount(Number(priorEntry.currentBalance))
          : 0;
      } else {
        let sum = 0;
        for (const chartOfAccountId of accountIds) {
          const priorEntry = await txRepo
            .createQueryBuilder('t')
            .where('t.businessId = :businessId', {
              businessId: scopedBusinessId,
            })
            .andWhere('t.chartOfAccountId = :chartOfAccountId', {
              chartOfAccountId,
            })
            .andWhere('t.transactionDate < :startDate', { startDate })
            .orderBy('t.transactionDate', 'DESC')
            .addOrderBy('t.createdAt', 'DESC')
            .addOrderBy('t.id', 'DESC')
            .getOne();
          if (priorEntry) {
            sum = this.roundAmount(sum + Number(priorEntry.currentBalance));
          }
        }
        openingBalance = sum;
      }
    }

    const qb = txRepo
      .createQueryBuilder('t')
      .where('t.businessId = :businessId', { businessId: scopedBusinessId })
      .andWhere('t.chartOfAccountId IN (:...accountIds)', { accountIds });

    if (startDate) {
      qb.andWhere('t.transactionDate >= :startDate', { startDate });
    }
    if (endDate) {
      qb.andWhere('t.transactionDate <= :endDate', { endDate });
    }

    const search = options.search?.trim();
    if (search) {
      qb.andWhere('t.description ILIKE :search', {
        search: `%${search}%`,
      });
    }

    const transactions = await qb
      .orderBy('t.transactionDate', 'ASC')
      .addOrderBy('t.createdAt', 'ASC')
      .addOrderBy('t.id', 'ASC')
      .getMany();

    const voucherNumberByRef = await this.resolveCommitteeVoucherNumbers(
      tenantDb,
      transactions,
    );

    let totalDebit = 0;
    let totalCredit = 0;

    const entries = transactions.map((tx) => {
      const debit = this.roundAmount(Number(tx.debitAmount ?? 0));
      const credit = this.roundAmount(Number(tx.creditAmount ?? 0));
      totalDebit = this.roundAmount(totalDebit + debit);
      totalCredit = this.roundAmount(totalCredit + credit);

      const voucherNumber =
        (tx.referenceId && voucherNumberByRef.get(tx.referenceId)) || null;

      return {
        id: tx.id,
        date: tx.transactionDate,
        voucherNumber,
        narration: tx.description,
        debitAmount: debit > 0 ? debit : null,
        creditAmount: credit > 0 ? credit : null,
        balance: this.roundAmount(Number(tx.currentBalance)),
        referenceType: tx.referenceType,
        referenceId: tx.referenceId,
        chartOfAccountId: tx.chartOfAccountId,
        createdAt: tx.createdAt,
        updatedAt: tx.updatedAt,
      };
    });

    const closingBalance = committee
      ? entries.length
        ? entries[entries.length - 1].balance
        : openingBalance
      : this.roundAmount(openingBalance + totalDebit - totalCredit);

    const { items: pagedEntries, meta } = paginateItems(
      entries,
      options.page,
      options.limit,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_LEDGER_VIEWED',
      description: committee
        ? `Committee ledger viewed for ${committee.committeeNumber}`
        : 'Committee ledger viewed for all committees',
      metadata: {
        committeeId: committee?.id ?? null,
        committeeNumber: committee?.committeeNumber ?? null,
        chartOfAccountId: committee?.committeeAccId ?? null,
        accountCount: accountIds.length,
        startDate: options.startDate ?? null,
        endDate: options.endDate ?? null,
        entryCount: meta.total,
      },
    });

    return {
      committee: committee ? this.mapCommittee(committee) : null,
      account:
        committee?.committeeAcc
          ? {
              id: committee.committeeAcc.id,
              code: committee.committeeAcc.code,
              name: committee.committeeAcc.name,
            }
          : null,
      period: {
        startDate: options.startDate ?? null,
        endDate: options.endDate ?? null,
      },
      openingBalance,
      totalDebit,
      totalCredit,
      closingBalance,
      entries: pagedEntries,
      meta,
    };
  }

  private async resolveCommitteeVoucherNumbers(
    tenantDb: DataSource,
    transactions: Transaction[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const paymentIds: string[] = [];
    const receiptIds: string[] = [];

    for (const tx of transactions) {
      if (!tx.referenceId) continue;
      if (
        tx.referenceType ===
        AccountTransactionReferenceType.COMMITTEE_PAYMENT_VOUCHER
      ) {
        paymentIds.push(tx.referenceId);
      } else if (
        tx.referenceType ===
        AccountTransactionReferenceType.COMMITTEE_RECEIPT_VOUCHER
      ) {
        receiptIds.push(tx.referenceId);
      }
    }

    if (paymentIds.length) {
      const payments = await tenantDb
        .getRepository(CommitteePaymentVoucher)
        .find({
          where: { id: In([...new Set(paymentIds)]) },
          select: ['id', 'voucherNumber'],
        });
      for (const row of payments) {
        map.set(row.id, row.voucherNumber);
      }
    }

    if (receiptIds.length) {
      const receipts = await tenantDb
        .getRepository(CommitteeReceiptVoucher)
        .find({
          where: { id: In([...new Set(receiptIds)]) },
          select: ['id', 'voucherNumber'],
        });
      for (const row of receipts) {
        map.set(row.id, row.voucherNumber);
      }
    }

    return map;
  }
}
