import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DataSource,
  EntityManager,
  EntityTarget,
  IsNull,
  Repository,
} from 'typeorm';
import { Party, PartyType } from 'src/tenant-db/entities/party.entity';
import { ChartOfAccount } from 'src/tenant-db/entities/chart-of-account.entity';
import { Loan } from 'src/tenant-db/entities/loan.entity';
import {
  Committee,
  CommitteeStatus,
} from 'src/tenant-db/entities/committee.entity';
import { CommitteeInstalment } from 'src/tenant-db/entities/committee-instalment.entity';
import { syncCommitteeInstalmentProfits } from 'src/tenant-db/helpers/committee-instalment-profit.helper';
import { User } from 'src/tenant-db/entities/user.entity';
import {
  PaymentMethod,
  VoucherStatus,
} from 'src/tenant-db/entities/voucher.entity';
import { AccountTransactionReferenceType } from 'src/tenant-db/entities/transaction.entity';
import { ActivityLogService } from '../activity-log.service';
import {
  ListAnalyticsService,
} from '../list-analytics.service';
import {
  endOfDay,
  parseDateRange,
  startOfDay,
} from '../report/report-query.helper';
import { TransactionService } from '../transaction.service';
import {
  CommitteePaymentVoucherPayload,
  CommitteeReceiptVoucherPayload,
  ContraVoucherPayload,
  ExpenseVoucherPayload,
  LoanPaymentVoucherPayload,
  LoanReceiptVoucherPayload,
  PartyVoucherPayload,
  VoucherConfig,
  VoucherCreateInput,
  VoucherCreatePayload,
  VoucherEntity,
  VoucherImportInput,
  VoucherListOptions,
  VoucherPaymentPayload,
  VoucherUpdatePayload,
} from './voucher.types';

@Injectable()
export class VoucherOperationsService {
  constructor(
    private readonly transactionService: TransactionService,
    private readonly activityLogService: ActivityLogService,
    private readonly listAnalyticsService: ListAnalyticsService,
  ) {}

  private roundAmount(value: number): number {
    return Math.round(Number(value) * 100) / 100;
  }

  private getRepo<T extends VoucherEntity>(
    source: DataSource | EntityManager,
    entity: EntityTarget<T>,
  ): Repository<T> {
    return source.getRepository(entity) as Repository<T>;
  }

  private assertCommitteeOpenForVoucher(committee: Committee): void {
    if (
      committee.status === CommitteeStatus.COMPLETED ||
      committee.status === CommitteeStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Cannot post vouchers against a completed or cancelled committee',
      );
    }
  }

  private async resolveCommitteeLedgerAccountId(
    manager: EntityManager,
    businessId: string,
    committeeId: string,
    options?: {
      committeeInstalmentId?: string;
    },
  ): Promise<string> {
    const committee = await manager.getRepository(Committee).findOne({
      where: { id: committeeId, businessId, deletedAt: IsNull() },
    });
    if (!committee) {
      throw new NotFoundException('Committee not found');
    }
    this.assertCommitteeOpenForVoucher(committee);

    if (options?.committeeInstalmentId) {
      const instalment = await manager
        .getRepository(CommitteeInstalment)
        .findOne({
          where: {
            id: options.committeeInstalmentId,
            committeeId: committee.id,
            deletedAt: IsNull(),
          },
        });
      if (!instalment) {
        throw new NotFoundException(
          'Committee instalment not found for this committee',
        );
      }
    }

    await this.assertPostableAccount(
      manager,
      businessId,
      committee.committeeAccId,
      'Committee ledger',
    );
    return committee.committeeAccId;
  }

  private isCommitteeVoucherRef(
    referenceType: AccountTransactionReferenceType | string,
  ): boolean {
    return (
      referenceType === 'COMMITTEE_PAYMENT_VOUCHER' ||
      referenceType === 'COMMITTEE_RECEIPT_VOUCHER' ||
      referenceType ===
        AccountTransactionReferenceType.COMMITTEE_PAYMENT_VOUCHER ||
      referenceType ===
        AccountTransactionReferenceType.COMMITTEE_RECEIPT_VOUCHER
    );
  }

  private isCommitteePaymentVoucherRef(
    referenceType: AccountTransactionReferenceType | string,
  ): boolean {
    return (
      referenceType === 'COMMITTEE_PAYMENT_VOUCHER' ||
      referenceType === AccountTransactionReferenceType.COMMITTEE_PAYMENT_VOUCHER
    );
  }

  /** Remaining instalment amount after payments is profit (not outstanding). */
  private async syncCommitteePaymentProfit(
    db: DataSource | EntityManager,
    config: VoucherConfig<VoucherEntity>,
    vouchers: Array<{ committeeInstalmentId?: string | null }>,
    extraInstalmentIds: string[] = [],
  ): Promise<void> {
    if (!this.isCommitteePaymentVoucherRef(config.referenceType)) {
      return;
    }
    const ids = [
      ...extraInstalmentIds,
      ...vouchers
        .map((row) => row.committeeInstalmentId)
        .filter((id): id is string => Boolean(id)),
    ];
    await syncCommitteeInstalmentProfits(db, ids);
  }

  private applyCommitteeVoucherJoins<T extends VoucherEntity>(
    qb: ReturnType<Repository<T>['createQueryBuilder']>,
    alias: string,
    businessId: string,
    referenceType: AccountTransactionReferenceType | string,
  ): void {
    qb.innerJoinAndSelect(`${alias}.committee`, 'committee')
      .innerJoinAndSelect(`${alias}.acc`, 'acc')
      .andWhere('committee.businessId = :businessId', { businessId })
      .andWhere('committee.deletedAt IS NULL');

    if (
      referenceType === 'COMMITTEE_PAYMENT_VOUCHER' ||
      referenceType === AccountTransactionReferenceType.COMMITTEE_PAYMENT_VOUCHER
    ) {
      qb.innerJoinAndSelect(
        `${alias}.committeeInstalment`,
        'committeeInstalment',
      );
    }
  }

  private async generateVoucherNumber<T extends VoucherEntity>(
    manager: EntityManager,
    config: VoucherConfig<T>,
  ): Promise<string> {
    const prefix = config.numberPrefix;
    const alias = 'voucher';
    const last = await this.getRepo(manager, config.entity)
      .createQueryBuilder(alias)
      .where(`${alias}.voucherNumber LIKE :pattern`, {
        pattern: `${prefix}-%`,
      })
      .orderBy(`${alias}.voucherNumber`, 'DESC')
      .getOne();

    let next = 1;
    if (last) {
      const suffix = String(last.voucherNumber).replace(`${prefix}-`, '');
      next = (parseInt(suffix, 10) || 0) + 1;
    }

    return `${prefix}-${String(next).padStart(5, '0')}`;
  }

  private async resolveCreatePayload<T extends VoucherEntity>(
    manager: EntityManager,
    config: VoucherConfig<T>,
    dto: VoucherCreateInput,
  ): Promise<VoucherCreatePayload> {
    const voucherNumber = await this.generateVoucherNumber(manager, config);
    return { ...dto, voucherNumber } as VoucherCreatePayload;
  }

  private applyPaymentFields(
    target: VoucherEntity,
    dto: VoucherPaymentPayload,
  ): void {
    if (!dto.voucherNumber?.trim()) {
      throw new BadRequestException('Voucher number is required');
    }
    target.voucherNumber = dto.voucherNumber.trim();
    target.paymentMethod = String(dto.paymentMethod);
    target.paymentDate =
      dto.paymentDate instanceof Date
        ? dto.paymentDate
        : new Date(dto.paymentDate);
    target.paymentAmount = this.roundAmount(dto.paymentAmount);
    target.remarks = dto.remarks?.trim() ?? null;
    const isCheque = dto.paymentMethod === PaymentMethod.CHEQUE;
    target.chequeNumber = isCheque ? dto.chequeNumber?.trim() ?? null : null;
    target.chequeDate =
      isCheque && dto.chequeDate ? new Date(dto.chequeDate) : null;
  }

  private async assertUniqueVoucherNumber<T extends VoucherEntity>(
    repo: Repository<T>,
    voucherNumber: string,
    excludeId?: string,
  ): Promise<void> {
    const existing = await repo.findOne({
      where: { voucherNumber } as never,
    });
    if (existing && existing.id !== excludeId) {
      throw new ConflictException(
        `Voucher number ${voucherNumber} already exists`,
      );
    }
  }

  private async loadPartyForBusiness(
    manager: EntityManager,
    businessId: string,
    partyId: string,
  ): Promise<Party> {
    const party = await manager.getRepository(Party).findOne({
      where: { id: partyId, businessId, deletedAt: IsNull() },
    });
    if (!party) {
      throw new NotFoundException('Party not found');
    }
    return party;
  }

  private resolvePartyLedgerAccountId(
    party: Party,
    side: 'receivable' | 'payable',
  ): string {
    const accountId =
      side === 'receivable'
        ? party.receivableAccountId
        : party.payableAccountId;

    if (!accountId) {
      throw new BadRequestException(
        `Party ${party.name} does not have a ${side} chart of account`,
      );
    }

    return accountId;
  }

  private async assertPostableAccount(
    manager: EntityManager,
    businessId: string,
    accountId: string,
    label: string,
  ): Promise<ChartOfAccount> {
    const account = await manager.getRepository(ChartOfAccount).findOne({
      where: { id: accountId, businessId, deletedAt: IsNull() },
    });
    if (!account) {
      throw new NotFoundException(`${label} chart of account not found`);
    }
    if (!account.isPostable) {
      throw new BadRequestException(
        `${label} account ${account.code} is not postable`,
      );
    }
    return account;
  }

  private async validatePartyVoucherAccounts(
    manager: EntityManager,
    businessId: string,
    partyId: string,
    accId: string,
    partyLedgerSide: 'receivable' | 'payable',
  ): Promise<{ party: Party; partyLedgerAccountId: string }> {
    const party = await this.loadPartyForBusiness(manager, businessId, partyId);
    const partyLedgerAccountId = this.resolvePartyLedgerAccountId(
      party,
      partyLedgerSide,
    );

    if (
      partyLedgerSide === 'receivable' &&
      party.type === PartyType.VENDOR
    ) {
      throw new BadRequestException(
        'Receivable vouchers are not allowed for vendor-only parties',
      );
    }
    if (
      partyLedgerSide === 'payable' &&
      party.type === PartyType.CUSTOMER
    ) {
      throw new BadRequestException(
        'Payable vouchers are not allowed for customer-only parties',
      );
    }

    await this.assertPostableAccount(manager, businessId, accId, 'Payment');
    await this.assertPostableAccount(
      manager,
      businessId,
      partyLedgerAccountId,
      'Party ledger',
    );

    return { party, partyLedgerAccountId };
  }

  private buildFullCreatePayload<T extends VoucherEntity>(
    voucher: T,
    config: VoucherConfig<T>,
    dto: VoucherUpdatePayload,
  ): VoucherCreatePayload {
    const payment: VoucherPaymentPayload = {
      voucherNumber: voucher.voucherNumber,
      paymentMethod: dto.paymentMethod ?? voucher.paymentMethod,
      paymentDate: dto.paymentDate ?? voucher.paymentDate,
      paymentAmount:
        dto.paymentAmount !== undefined
          ? this.roundAmount(Number(dto.paymentAmount))
          : this.roundAmount(Number(voucher.paymentAmount)),
      chequeNumber: dto.chequeNumber ?? voucher.chequeNumber ?? undefined,
      chequeDate:
        dto.chequeDate ??
        (voucher.chequeDate ? voucher.chequeDate.toISOString() : undefined),
      remarks: dto.remarks ?? voucher.remarks ?? undefined,
    };

    if (config.hasParty) {
      return {
        ...payment,
        partyId: dto.partyId ?? voucher.partyId!,
        accId: dto.accId ?? voucher.accId!,
        invoiceId:
          dto.invoiceId !== undefined
            ? dto.invoiceId
            : voucher.invoiceId ?? undefined,
        isPrebooking:
          dto.isPrebooking !== undefined
            ? dto.isPrebooking === true
            : voucher.isPrebooking === true,
      };
    }

    if (config.referenceType === 'EXPENSE_VOUCHER') {
      return {
        ...payment,
        expenseAccId: dto.expenseAccId ?? voucher.expenseAccId!,
        accId: dto.accId ?? voucher.accId!,
      };
    }

    if (config.referenceType === 'LOAN_RECEIPT_VOUCHER') {
      return {
        ...payment,
        loanId: dto.loanId ?? voucher.loanId!,
        accId: dto.accId ?? voucher.accId!,
      };
    }

    if (config.referenceType === 'LOAN_PAYMENT_VOUCHER') {
      return {
        ...payment,
        loanId: dto.loanId ?? voucher.loanId!,
        accId: dto.accId ?? voucher.accId!,
        principalAmount:
          dto.principalAmount !== undefined
            ? this.roundAmount(Number(dto.principalAmount))
            : this.roundAmount(Number(voucher.principalAmount ?? 0)),
        interestAmount:
          dto.interestAmount !== undefined
            ? this.roundAmount(Number(dto.interestAmount))
            : this.roundAmount(Number(voucher.interestAmount ?? 0)),
        feeAmount:
          dto.feeAmount !== undefined
            ? this.roundAmount(Number(dto.feeAmount))
            : this.roundAmount(Number(voucher.feeAmount ?? 0)),
        penaltyAmount:
          dto.penaltyAmount !== undefined
            ? this.roundAmount(Number(dto.penaltyAmount))
            : this.roundAmount(Number(voucher.penaltyAmount ?? 0)),
      };
    }

    if (config.referenceType === 'COMMITTEE_RECEIPT_VOUCHER') {
      return {
        ...payment,
        committeeId: dto.committeeId ?? voucher.committeeId!,
        accId: dto.accId ?? voucher.accId!,
      };
    }

    if (config.referenceType === 'COMMITTEE_PAYMENT_VOUCHER') {
      return {
        ...payment,
        committeeId: dto.committeeId ?? voucher.committeeId!,
        committeeInstalmentId:
          dto.committeeInstalmentId ?? voucher.committeeInstalmentId!,
        accId: dto.accId ?? voucher.accId!,
      };
    }

    return {
      ...payment,
      fromAccId: dto.fromAccId ?? voucher.fromAccId!,
      toAccId: dto.toAccId ?? voucher.toAccId!,
    };
  }

  private async validateCreatePayload<T extends VoucherEntity>(
    manager: EntityManager,
    businessId: string,
    config: VoucherConfig<T>,
    dto: VoucherCreatePayload,
    options?: { excludeVoucherId?: string },
  ): Promise<{ partyLedgerAccountId?: string }> {
    const voucherNumber = dto.voucherNumber?.trim();
    if (!voucherNumber) {
      throw new BadRequestException('Voucher number is required');
    }
    await this.assertUniqueVoucherNumber(
      this.getRepo(manager, config.entity),
      voucherNumber,
      options?.excludeVoucherId,
    );

    if (config.hasParty) {
      const { partyId, accId } = dto as PartyVoucherPayload;
      const partyLedgerSide =
        config.referenceType === 'PAYMENT_VOUCHER' ||
        config.referenceType === 'PURCHASE_RETURN_VOUCHER'
          ? 'payable'
          : 'receivable';
      const { partyLedgerAccountId } = await this.validatePartyVoucherAccounts(
        manager,
        businessId,
        partyId,
        accId,
        partyLedgerSide,
      );
      return { partyLedgerAccountId };
    }

    if (config.referenceType === 'EXPENSE_VOUCHER') {
      const { expenseAccId, accId } = dto as ExpenseVoucherPayload;
      await this.assertPostableAccount(
        manager,
        businessId,
        expenseAccId,
        'Expense',
      );
      await this.assertPostableAccount(manager, businessId, accId, 'Payment');
      return {};
    }

    if (config.referenceType === 'CONTRA_VOUCHER') {
      const { fromAccId, toAccId } = dto as ContraVoucherPayload;
      if (fromAccId === toAccId) {
        throw new BadRequestException(
          'Source and destination accounts must be different',
        );
      }
      await this.assertPostableAccount(
        manager,
        businessId,
        fromAccId,
        'Source',
      );
      await this.assertPostableAccount(
        manager,
        businessId,
        toAccId,
        'Destination',
      );
      return {};
    }

    if (config.referenceType === 'LOAN_RECEIPT_VOUCHER') {
      const { loanId, accId } = dto as LoanReceiptVoucherPayload;
      const loan = await manager.getRepository(Loan).findOne({
        where: { id: loanId, businessId, deletedAt: IsNull() },
      });
      if (!loan) {
        throw new NotFoundException('Loan not found');
      }
      await this.assertPostableAccount(
        manager,
        businessId,
        loan.loanAccId,
        'Loan ledger',
      );
      await this.assertPostableAccount(
        manager,
        businessId,
        accId,
        'Receiving',
      );
      return { partyLedgerAccountId: loan.loanAccId };
    }

    if (config.referenceType === 'LOAN_PAYMENT_VOUCHER') {
      const {
        loanId,
        accId,
        principalAmount,
        interestAmount,
        feeAmount,
        penaltyAmount,
        paymentAmount,
      } = dto as LoanPaymentVoucherPayload;
      const loan = await manager.getRepository(Loan).findOne({
        where: { id: loanId, businessId, deletedAt: IsNull() },
      });
      if (!loan) {
        throw new NotFoundException('Loan not found');
      }
      await this.assertPostableAccount(
        manager,
        businessId,
        loan.loanAccId,
        'Loan ledger',
      );
      await this.assertPostableAccount(manager, businessId, accId, 'Payment');

      const principal = this.roundAmount(Number(principalAmount ?? 0));
      const interest = this.roundAmount(Number(interestAmount ?? 0));
      const fee = this.roundAmount(Number(feeAmount ?? 0));
      const penalty = this.roundAmount(Number(penaltyAmount ?? 0));
      if (principal < 0 || interest < 0 || fee < 0 || penalty < 0) {
        throw new BadRequestException(
          'Loan payment components cannot be negative',
        );
      }
      const componentsTotal = this.roundAmount(
        principal + interest + fee + penalty,
      );
      if (this.roundAmount(Number(paymentAmount)) !== componentsTotal) {
        throw new BadRequestException(
          'Payment amount must equal principal + interest + fee + penalty',
        );
      }
      return { partyLedgerAccountId: loan.loanAccId };
    }

    if (config.referenceType === 'COMMITTEE_RECEIPT_VOUCHER') {
      const receiptDto = dto as CommitteeReceiptVoucherPayload;
      await this.assertPostableAccount(
        manager,
        businessId,
        receiptDto.accId,
        'Receiving',
      );
      if (!receiptDto.committeeId) {
        throw new BadRequestException(
          'committeeId is required for committee receipts',
        );
      }
      const committeeAccId = await this.resolveCommitteeLedgerAccountId(
        manager,
        businessId,
        receiptDto.committeeId,
      );
      return { partyLedgerAccountId: committeeAccId };
    }

    if (config.referenceType === 'COMMITTEE_PAYMENT_VOUCHER') {
      const paymentDto = dto as CommitteePaymentVoucherPayload;
      await this.assertPostableAccount(
        manager,
        businessId,
        paymentDto.accId,
        'Payment',
      );
      if (!paymentDto.committeeId || !paymentDto.committeeInstalmentId) {
        throw new BadRequestException(
          'committeeId and committeeInstalmentId are required for committee payments',
        );
      }
      const committeeAccId = await this.resolveCommitteeLedgerAccountId(
        manager,
        businessId,
        paymentDto.committeeId,
        { committeeInstalmentId: paymentDto.committeeInstalmentId },
      );
      return { partyLedgerAccountId: committeeAccId };
    }

    return {};
  }

  private buildEntityFromCreate<T extends VoucherEntity>(
    config: VoucherConfig<T>,
    dto: VoucherCreatePayload,
    userId: string,
  ): T {
    const repo = {} as T;
    this.applyPaymentFields(repo, dto);
    repo.status = VoucherStatus.PENDING;
    repo.createdBy = userId;

    if (config.hasParty) {
      const partyDto = dto as PartyVoucherPayload;
      repo.partyId = partyDto.partyId;
      repo.accId = partyDto.accId;
      if (partyDto.invoiceId !== undefined) {
        repo.invoiceId = partyDto.invoiceId ?? null;
      }
      if (config.referenceType === 'RECEIPT_VOUCHER') {
        repo.isPrebooking = partyDto.isPrebooking === true;
      }
    } else if (config.referenceType === 'EXPENSE_VOUCHER') {
      const expenseDto = dto as ExpenseVoucherPayload;
      repo.expenseAccId = expenseDto.expenseAccId;
      repo.accId = expenseDto.accId;
    } else if (config.referenceType === 'CONTRA_VOUCHER') {
      const contraDto = dto as ContraVoucherPayload;
      repo.fromAccId = contraDto.fromAccId;
      repo.toAccId = contraDto.toAccId;
    } else if (config.referenceType === 'LOAN_RECEIPT_VOUCHER') {
      const loanReceiptDto = dto as LoanReceiptVoucherPayload;
      repo.loanId = loanReceiptDto.loanId;
      repo.accId = loanReceiptDto.accId;
    } else if (config.referenceType === 'LOAN_PAYMENT_VOUCHER') {
      const loanPaymentDto = dto as LoanPaymentVoucherPayload;
      repo.loanId = loanPaymentDto.loanId;
      repo.accId = loanPaymentDto.accId;
      repo.principalAmount = this.roundAmount(
        Number(loanPaymentDto.principalAmount),
      );
      repo.interestAmount = this.roundAmount(
        Number(loanPaymentDto.interestAmount),
      );
      repo.feeAmount = this.roundAmount(Number(loanPaymentDto.feeAmount));
      repo.penaltyAmount = this.roundAmount(
        Number(loanPaymentDto.penaltyAmount),
      );
    } else if (config.referenceType === 'COMMITTEE_RECEIPT_VOUCHER') {
      const committeeReceiptDto = dto as CommitteeReceiptVoucherPayload;
      repo.committeeId = committeeReceiptDto.committeeId;
      repo.accId = committeeReceiptDto.accId;
    } else if (config.referenceType === 'COMMITTEE_PAYMENT_VOUCHER') {
      const committeePaymentDto = dto as CommitteePaymentVoucherPayload;
      repo.committeeId = committeePaymentDto.committeeId;
      repo.committeeInstalmentId = committeePaymentDto.committeeInstalmentId;
      repo.accId = committeePaymentDto.accId;
    }

    return repo;
  }

  private applyUpdateFields<T extends VoucherEntity>(
    voucher: T,
    config: VoucherConfig<T>,
    dto: VoucherUpdatePayload,
  ): void {
    if (dto.paymentMethod !== undefined) {
      voucher.paymentMethod = dto.paymentMethod as string;
    }
    if (dto.paymentDate !== undefined) {
      voucher.paymentDate = new Date(String(dto.paymentDate));
    }
    if (dto.paymentAmount !== undefined) {
      voucher.paymentAmount = this.roundAmount(Number(dto.paymentAmount));
    }
    if (dto.remarks !== undefined) {
      voucher.remarks = dto.remarks ? String(dto.remarks).trim() : null;
    }
    if (dto.chequeNumber !== undefined) {
      voucher.chequeNumber = dto.chequeNumber
        ? String(dto.chequeNumber).trim()
        : null;
    }
    if (dto.chequeDate !== undefined) {
      voucher.chequeDate = dto.chequeDate
        ? new Date(String(dto.chequeDate))
        : null;
    }

    if (config.hasParty) {
      if (dto.partyId !== undefined) {
        voucher.partyId = String(dto.partyId);
      }
      if (dto.accId !== undefined) {
        voucher.accId = String(dto.accId);
      }
      if (dto.invoiceId !== undefined) {
        voucher.invoiceId = dto.invoiceId ? String(dto.invoiceId) : null;
      }
      if (
        config.referenceType === 'RECEIPT_VOUCHER' &&
        dto.isPrebooking !== undefined
      ) {
        voucher.isPrebooking = dto.isPrebooking === true;
      }
    } else if (config.referenceType === 'EXPENSE_VOUCHER') {
      if (dto.expenseAccId !== undefined) {
        voucher.expenseAccId = String(dto.expenseAccId);
      }
      if (dto.accId !== undefined) {
        voucher.accId = String(dto.accId);
      }
    } else if (config.referenceType === 'CONTRA_VOUCHER') {
      if (dto.fromAccId !== undefined) {
        voucher.fromAccId = String(dto.fromAccId);
      }
      if (dto.toAccId !== undefined) {
        voucher.toAccId = String(dto.toAccId);
      }
    } else if (config.referenceType === 'LOAN_RECEIPT_VOUCHER') {
      if (dto.loanId !== undefined) {
        voucher.loanId = String(dto.loanId);
      }
      if (dto.accId !== undefined) {
        voucher.accId = String(dto.accId);
      }
    } else if (config.referenceType === 'LOAN_PAYMENT_VOUCHER') {
      if (dto.loanId !== undefined) {
        voucher.loanId = String(dto.loanId);
      }
      if (dto.accId !== undefined) {
        voucher.accId = String(dto.accId);
      }
      if (dto.principalAmount !== undefined) {
        voucher.principalAmount = this.roundAmount(Number(dto.principalAmount));
      }
      if (dto.interestAmount !== undefined) {
        voucher.interestAmount = this.roundAmount(Number(dto.interestAmount));
      }
      if (dto.feeAmount !== undefined) {
        voucher.feeAmount = this.roundAmount(Number(dto.feeAmount));
      }
      if (dto.penaltyAmount !== undefined) {
        voucher.penaltyAmount = this.roundAmount(Number(dto.penaltyAmount));
      }
    } else if (config.referenceType === 'COMMITTEE_RECEIPT_VOUCHER') {
      if (dto.committeeId !== undefined) {
        voucher.committeeId = String(dto.committeeId);
      }
      if (dto.accId !== undefined) {
        voucher.accId = String(dto.accId);
      }
    } else if (config.referenceType === 'COMMITTEE_PAYMENT_VOUCHER') {
      if (dto.committeeId !== undefined) {
        voucher.committeeId = String(dto.committeeId);
      }
      if (dto.committeeInstalmentId !== undefined) {
        voucher.committeeInstalmentId = String(dto.committeeInstalmentId);
      }
      if (dto.accId !== undefined) {
        voucher.accId = String(dto.accId);
      }
    }
  }

  private assertEditable(voucher: VoucherEntity): void {
    if (voucher.status !== VoucherStatus.PENDING) {
      throw new BadRequestException('Only pending vouchers can be modified');
    }
  }

  private async resolvePartyLedgerForVoucher<T extends VoucherEntity>(
    manager: EntityManager,
    businessId: string,
    config: VoucherConfig<T>,
    voucher: T,
  ): Promise<string | undefined> {
    if (!config.hasParty) {
      if (this.isCommitteeVoucherRef(config.referenceType)) {
        if (!voucher.committeeId) {
          throw new BadRequestException('committeeId is required');
        }
        return this.resolveCommitteeLedgerAccountId(
          manager,
          businessId,
          voucher.committeeId,
          {
            committeeInstalmentId: voucher.committeeInstalmentId ?? undefined,
          },
        );
      }

      if (
        config.referenceType !== 'LOAN_RECEIPT_VOUCHER' &&
        config.referenceType !== 'LOAN_PAYMENT_VOUCHER'
      ) {
        return undefined;
      }

      const loan = await manager.getRepository(Loan).findOne({
        where: { id: voucher.loanId!, businessId, deletedAt: IsNull() },
      });
      if (!loan) {
        throw new NotFoundException('Loan not found');
      }
      await this.assertPostableAccount(
        manager,
        businessId,
        loan.loanAccId,
        'Loan ledger',
      );
      return loan.loanAccId;
    }

    const partyLedgerSide =
      config.referenceType === 'PAYMENT_VOUCHER' ||
      config.referenceType === 'PURCHASE_RETURN_VOUCHER'
        ? 'payable'
        : 'receivable';

    const { partyLedgerAccountId } = await this.validatePartyVoucherAccounts(
      manager,
      businessId,
      voucher.partyId!,
      voucher.accId!,
      partyLedgerSide,
    );
    return partyLedgerAccountId;
  }

  private resolveVoucherJournalDescription(
    voucher: VoucherEntity,
    fallback: string,
  ): string {
    const remarks = voucher.remarks?.trim();
    return remarks || fallback;
  }

  private resolveJournalReferenceType<T extends VoucherEntity>(
    config: VoucherConfig<T>,
    voucher: T,
  ): AccountTransactionReferenceType {
    if (
      config.referenceType === AccountTransactionReferenceType.RECEIPT_VOUCHER &&
      voucher.isPrebooking === true
    ) {
      return AccountTransactionReferenceType.PREBOOKING_VOUCHER;
    }
    return config.referenceType;
  }

  private async postApprovalJournal<T extends VoucherEntity>(
    manager: EntityManager,
    businessId: string,
    config: VoucherConfig<T>,
    voucher: T,
    partyLedgerAccountId?: string,
  ): Promise<void> {
    const amount = this.roundAmount(Number(voucher.paymentAmount));
    const journalDescription = this.resolveVoucherJournalDescription(
      voucher,
      `${config.activityKey} ${voucher.voucherNumber}`,
    );
    const lines = config.buildJournalLines(voucher, partyLedgerAccountId).map(
      (line) => ({
        ...line,
        description: journalDescription,
        debitAmount: line.debitAmount
          ? this.roundAmount(line.debitAmount)
          : undefined,
        creditAmount: line.creditAmount
          ? this.roundAmount(line.creditAmount)
          : undefined,
      }),
    );

    if (this.roundAmount(amount) <= 0) {
      throw new BadRequestException('Payment amount must be greater than zero');
    }

    await this.transactionService.postJournal(manager, {
      businessId,
      referenceType: this.resolveJournalReferenceType(config, voucher),
      referenceId: voucher.id,
      partyId: voucher.partyId ?? null,
      transactionDate: voucher.paymentDate,
      description: journalDescription,
      lines,
    });
  }

  async create<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    items: VoucherCreateInput[],
    userId: string,
  ) {
    const savedIds: string[] = [];

    for (const dto of items) {
      const voucher = await tenantDb.transaction(async (manager) => {
        const payload = await this.resolveCreatePayload(manager, config, dto);
        await this.validateCreatePayload(manager, businessId, config, payload);
        const entity = this.buildEntityFromCreate(config, payload, userId);
        return this.getRepo(manager, config.entity).save(entity);
      });
      savedIds.push(voucher.id);
    }

    const vouchers = await this.loadVouchersByIdsInOrder(
      tenantDb,
      businessId,
      config,
      savedIds,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: userId,
      businessId,
      action: `${config.activityKey}_CREATED`,
      description: `${vouchers.length} ${config.activityKey}(s) created`,
      metadata: { voucherIds: savedIds },
    });

    return { vouchers, result: vouchers };
  }

  async createAndApprove<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    items: VoucherCreateInput[],
    userId: string,
  ) {
    const savedIds: string[] = [];

    for (const dto of items) {
      const voucher = await tenantDb.transaction(async (manager) => {
        const payload = await this.resolveCreatePayload(manager, config, dto);
        const validation = await this.validateCreatePayload(
          manager,
          businessId,
          config,
          payload,
        );
        const entity = this.buildEntityFromCreate(config, payload, userId);
        const created = await this.getRepo(manager, config.entity).save(entity);
        const partyLedgerAccountId =
          validation.partyLedgerAccountId ??
          (config.hasParty
            ? await this.resolvePartyLedgerForVoucher(
                manager,
                businessId,
                config,
                created,
              )
            : undefined);

        created.status = VoucherStatus.PAID;
        const approved = await this.getRepo(manager, config.entity).save(created);
        await this.postApprovalJournal(
          manager,
          businessId,
          config,
          approved,
          partyLedgerAccountId,
        );
        return approved;
      });
      savedIds.push(voucher.id);
    }

    const vouchers = await this.loadVouchersByIdsInOrder(
      tenantDb,
      businessId,
      config,
      savedIds,
    );

    await this.syncCommitteePaymentProfit(tenantDb, config, vouchers);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: userId,
      businessId,
      action: `${config.activityKey}_CREATED_AND_APPROVED`,
      description: `${vouchers.length} ${config.activityKey}(s) created and approved`,
      metadata: { voucherIds: savedIds },
    });

    return { vouchers, result: vouchers };
  }

  async createImportedAndApprove<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    dto: VoucherImportInput,
    userId: string,
  ): Promise<T> {
    return tenantDb.transaction(async (manager) => {
      const voucherNumber = dto.voucherNumber?.trim();
      if (!voucherNumber) {
        throw new BadRequestException('Voucher number is required');
      }

      const payload = {
        ...dto,
        voucherNumber,
      } as VoucherCreatePayload;

      const validation = await this.validateCreatePayload(
        manager,
        businessId,
        config,
        payload,
      );
      const entity = this.buildEntityFromCreate(config, payload, userId);
      const created = await this.getRepo(manager, config.entity).save(entity);
      const partyLedgerAccountId =
        validation.partyLedgerAccountId ??
        (config.hasParty
          ? await this.resolvePartyLedgerForVoucher(
              manager,
              businessId,
              config,
              created,
            )
          : undefined);

      created.status = VoucherStatus.PAID;
      const approved = await this.getRepo(manager, config.entity).save(created);
      await this.postApprovalJournal(
        manager,
        businessId,
        config,
        approved,
        partyLedgerAccountId,
      );
      await this.syncCommitteePaymentProfit(manager, config, [approved]);
      return approved;
    });
  }

  async createImported<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    dto: VoucherImportInput,
    userId: string,
  ): Promise<T> {
    return tenantDb.transaction(async (manager) => {
      const voucherNumber = dto.voucherNumber?.trim();
      if (!voucherNumber) {
        throw new BadRequestException('Voucher number is required');
      }

      const payload = {
        ...dto,
        voucherNumber,
      } as VoucherCreatePayload;

      await this.validateCreatePayload(manager, businessId, config, payload);
      const entity = this.buildEntityFromCreate(config, payload, userId);
      return this.getRepo(manager, config.entity).save(entity);
    });
  }

  async list<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    options: VoucherListOptions,
    userId: string,
  ) {
    const page = Math.max(1, Number(options.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(options.limit) || 30));
    const alias = 'voucher';
    const { startDate: parsedStartDate, endDate: parsedEndDate } =
      parseDateRange(options.startDate, options.endDate);
    const normalizedPaymentMethod = options.paymentMethod
      ? String(options.paymentMethod).trim().toUpperCase()
      : undefined;

    if (
      normalizedPaymentMethod &&
      !Object.values(PaymentMethod).includes(
        normalizedPaymentMethod as PaymentMethod,
      )
    ) {
      throw new BadRequestException(
        `Invalid paymentMethod. Use one of: ${Object.values(PaymentMethod).join(', ')}`,
      );
    }

    const qb = tenantDb
      .getRepository(config.entity)
      .createQueryBuilder(alias);

    if (config.hasParty) {
      qb.innerJoinAndSelect(`${alias}.party`, 'party')
        .innerJoinAndSelect(`${alias}.acc`, 'acc')
        .where('party.businessId = :businessId', { businessId });
    } else if (config.referenceType === 'CONTRA_VOUCHER') {
      qb.innerJoinAndSelect(`${alias}.fromAcc`, 'fromAcc')
        .innerJoinAndSelect(`${alias}.toAcc`, 'toAcc')
        .where('fromAcc.businessId = :businessId', { businessId });
    } else if (
      config.referenceType === 'LOAN_RECEIPT_VOUCHER' ||
      config.referenceType === 'LOAN_PAYMENT_VOUCHER'
    ) {
      qb.innerJoinAndSelect(`${alias}.loan`, 'loan')
        .innerJoinAndSelect(`${alias}.acc`, 'acc')
        .where('loan.businessId = :businessId', { businessId })
        .andWhere('loan.deletedAt IS NULL');
    } else if (this.isCommitteeVoucherRef(config.referenceType)) {
      this.applyCommitteeVoucherJoins(
        qb,
        alias,
        businessId,
        config.referenceType,
      );
    } else {
      qb.innerJoinAndSelect(`${alias}.acc`, 'acc')
        .leftJoinAndSelect(`${alias}.expenseAcc`, 'expenseAcc')
        .where('acc.businessId = :businessId', { businessId });
    }
    qb.leftJoinAndSelect(`${alias}.createdByUser`, 'createdByUser');

    if (options.status) {
      qb.andWhere(`${alias}.status = :status`, { status: options.status });
    }

    if (
      this.isCommitteeVoucherRef(config.referenceType) &&
      options.committeeId
    ) {
      qb.andWhere(`${alias}.committeeId = :committeeId`, {
        committeeId: options.committeeId,
      });
    }

    if (
      config.referenceType === 'COMMITTEE_PAYMENT_VOUCHER' &&
      options.committeeInstalmentId
    ) {
      qb.andWhere(`${alias}.committeeInstalmentId = :committeeInstalmentId`, {
        committeeInstalmentId: options.committeeInstalmentId,
      });
    }

    if (
      options.isPrebooking !== undefined &&
      config.referenceType === 'RECEIPT_VOUCHER'
    ) {
      qb.andWhere(`${alias}.isPrebooking = :isPrebooking`, {
        isPrebooking: options.isPrebooking,
      });
    }

    if (options.search?.trim()) {
      qb.andWhere(`${alias}.voucherNumber ILIKE :search`, {
        search: `%${options.search.trim()}%`,
      });
    }
    if (normalizedPaymentMethod) {
      qb.andWhere(`${alias}.paymentMethod = :paymentMethod`, {
        paymentMethod: normalizedPaymentMethod,
      });
    }
    if (parsedStartDate) {
      qb.andWhere(`${alias}.paymentDate >= :startDate`, {
        startDate: startOfDay(parsedStartDate),
      });
    }
    if (parsedEndDate) {
      qb.andWhere(`${alias}.paymentDate <= :endDate`, {
        endDate: endOfDay(parsedEndDate),
      });
    }

    qb.orderBy(`${alias}.paymentDate`, 'DESC')
      .addOrderBy(`${alias}.voucherNumber`, 'DESC')
      .addOrderBy(`${alias}.createdAt`, 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    const [[vouchers, total], analytics] = await Promise.all([
      qb.getManyAndCount(),
      config.hasParty
        ? this.listAnalyticsService.getVoucherAnalyticsByActivityKey(
            tenantDb,
            businessId,
            config.activityKey,
          )
        : Promise.resolve(null),
    ]);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: userId,
      businessId,
      action: `${config.activityKey}_LISTED`,
      description: `${config.activityKey} list fetched`,
      metadata: { total, page, limit },
    });

    return {
      result: vouchers,
      meta: { total, page, limit },
      ...(analytics ? { analytics } : {}),
    };
  }

  async getById<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    id: string,
    userId: string,
  ) {
    const voucher = await this.findVoucherOrThrow(
      tenantDb,
      businessId,
      config,
      { id },
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: userId,
      businessId,
      action: `${config.activityKey}_VIEWED`,
      description: `${config.activityKey} ${voucher.voucherNumber} viewed`,
      metadata: { voucherId: voucher.id },
    });

    return voucher;
  }

  async getByNumber<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    voucherNumber: string,
    userId: string,
  ) {
    const code = voucherNumber?.trim();
    if (!code) {
      throw new BadRequestException('Voucher number is required');
    }

    const voucher = await this.findVoucherOrThrow(
      tenantDb,
      businessId,
      config,
      { voucherNumber: code },
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: userId,
      businessId,
      action: `${config.activityKey}_VIEWED`,
      description: `${config.activityKey} ${voucher.voucherNumber} viewed`,
      metadata: { voucherId: voucher.id, voucherNumber: voucher.voucherNumber },
    });

    return voucher;
  }

  /**
   * Reload vouchers with list relations, preserving the given id order
   * (bulk create input order).
   */
  private async loadVouchersByIdsInOrder<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    ids: string[],
  ): Promise<T[]> {
    if (ids.length === 0) {
      return [];
    }

    const loaded = await Promise.all(
      ids.map((id) =>
        this.findVoucherOrThrow(tenantDb, businessId, config, { id }),
      ),
    );

    return loaded;
  }

  private async findVoucherOrThrow<T extends VoucherEntity>(
    tenantDb: DataSource | EntityManager,
    businessId: string,
    config: VoucherConfig<T>,
    lookup: { id: string } | { voucherNumber: string },
  ): Promise<T> {
    const alias = 'voucher';
    const qb = tenantDb
      .getRepository(config.entity)
      .createQueryBuilder(alias);

    if ('id' in lookup) {
      qb.where(`${alias}.id = :id`, { id: lookup.id });
    } else {
      qb.where(`${alias}.voucherNumber = :voucherNumber`, {
        voucherNumber: lookup.voucherNumber,
      });
    }

    if (config.hasParty) {
      qb.innerJoinAndSelect(`${alias}.party`, 'party')
        .innerJoinAndSelect(`${alias}.acc`, 'acc')
        .andWhere('party.businessId = :businessId', { businessId });
    } else if (config.referenceType === 'CONTRA_VOUCHER') {
      qb.innerJoinAndSelect(`${alias}.fromAcc`, 'fromAcc')
        .innerJoinAndSelect(`${alias}.toAcc`, 'toAcc')
        .andWhere('fromAcc.businessId = :businessId', { businessId });
    } else if (
      config.referenceType === 'LOAN_RECEIPT_VOUCHER' ||
      config.referenceType === 'LOAN_PAYMENT_VOUCHER'
    ) {
      qb.innerJoinAndSelect(`${alias}.loan`, 'loan')
        .innerJoinAndSelect(`${alias}.acc`, 'acc')
        .andWhere('loan.businessId = :businessId', { businessId })
        .andWhere('loan.deletedAt IS NULL');
    } else if (this.isCommitteeVoucherRef(config.referenceType)) {
      this.applyCommitteeVoucherJoins(
        qb,
        alias,
        businessId,
        config.referenceType,
      );
    } else {
      qb.innerJoinAndSelect(`${alias}.acc`, 'acc')
        .leftJoinAndSelect(`${alias}.expenseAcc`, 'expenseAcc')
        .andWhere('acc.businessId = :businessId', { businessId });
    }

    qb.leftJoinAndSelect(`${alias}.createdByUser`, 'createdByUser');

    const voucher = await qb.getOne();
    if (!voucher) {
      throw new NotFoundException('Voucher not found');
    }
    return voucher as T;
  }

  async edit<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    id: string,
    dto: VoucherUpdatePayload,
    userId: string,
  ) {
    const updated = await tenantDb.transaction(async (manager) => {
      const voucher = await this.findVoucherOrThrow(
        manager.connection,
        businessId,
        config,
        { id },
      );
      this.assertEditable(voucher);
      this.applyUpdateFields(voucher, config, dto);

      const validationPayload = this.buildFullCreatePayload(
        voucher,
        config,
        dto,
      );

      await this.validateCreatePayload(
        manager,
        businessId,
        config,
        validationPayload,
        { excludeVoucherId: voucher.id },
      );

      return this.getRepo(manager, config.entity).save(voucher);
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: userId,
      businessId,
      action: `${config.activityKey}_UPDATED`,
      description: `${config.activityKey} ${updated.voucherNumber} updated`,
      metadata: { voucherId: updated.id },
    });

    return updated;
  }

  async editApproved<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    id: string,
    dto: VoucherUpdatePayload,
    userId: string,
  ) {
    let previousInstalmentId: string | undefined;
    const updated = await tenantDb.transaction(async (manager) => {
      const voucher = await this.findVoucherOrThrow(
        manager.connection,
        businessId,
        config,
        { id },
      );

      if (voucher.status !== VoucherStatus.PAID) {
        throw new BadRequestException(
          'Only approved vouchers can be modified with this operation',
        );
      }

      previousInstalmentId = voucher.committeeInstalmentId ?? undefined;

      const previousReferenceType = this.resolveJournalReferenceType(
        config,
        voucher,
      );

      this.applyUpdateFields(voucher, config, dto);
      const validationPayload = this.buildFullCreatePayload(
        voucher,
        config,
        dto,
      );
      const validation = await this.validateCreatePayload(
        manager,
        businessId,
        config,
        validationPayload,
        { excludeVoucherId: voucher.id },
      );
      const partyLedgerAccountId =
        validation.partyLedgerAccountId ??
        (await this.resolvePartyLedgerForVoucher(
          manager,
          businessId,
          config,
          voucher,
        ));

      await this.transactionService.deleteLedgerEntriesByReference(manager, {
        businessId,
        referenceType: previousReferenceType,
        referenceId: voucher.id,
      });

      const saved = await this.getRepo(manager, config.entity).save(voucher);
      await this.postApprovalJournal(
        manager,
        businessId,
        config,
        saved,
        partyLedgerAccountId,
      );

      return saved;
    });

    await this.syncCommitteePaymentProfit(
      tenantDb,
      config,
      [updated],
      previousInstalmentId ? [previousInstalmentId] : [],
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: userId,
      businessId,
      action: `${config.activityKey}_APPROVED_UPDATED`,
      description: `${config.activityKey} ${updated.voucherNumber} approved voucher updated`,
      metadata: { voucherId: updated.id },
    });

    return updated;
  }

  async approve<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    id: string,
    userId: string,
  ) {
    const approved = await tenantDb.transaction(async (manager) => {
      const voucher = await this.findVoucherOrThrow(
        manager.connection,
        businessId,
        config,
        { id },
      );

      if (voucher.status === VoucherStatus.PAID) {
        throw new BadRequestException('Voucher is already approved');
      }
      if (voucher.status === VoucherStatus.CANCELLED) {
        throw new BadRequestException('Cancelled vouchers cannot be approved');
      }

      const partyLedgerAccountId = await this.resolvePartyLedgerForVoucher(
        manager,
        businessId,
        config,
        voucher,
      );

      if (config.referenceType === 'EXPENSE_VOUCHER') {
        await this.validateCreatePayload(
          manager,
          businessId,
          config,
          {
            voucherNumber: voucher.voucherNumber,
            paymentMethod: voucher.paymentMethod,
            paymentDate: voucher.paymentDate,
            paymentAmount: voucher.paymentAmount,
            expenseAccId: voucher.expenseAccId,
            accId: voucher.accId,
          },
          { excludeVoucherId: voucher.id },
        );
      } else if (config.referenceType === 'CONTRA_VOUCHER') {
        await this.validateCreatePayload(
          manager,
          businessId,
          config,
          {
            voucherNumber: voucher.voucherNumber,
            paymentMethod: voucher.paymentMethod,
            paymentDate: voucher.paymentDate,
            paymentAmount: voucher.paymentAmount,
            fromAccId: voucher.fromAccId,
            toAccId: voucher.toAccId,
          },
          { excludeVoucherId: voucher.id },
        );
      } else if (config.referenceType === 'LOAN_RECEIPT_VOUCHER') {
        await this.validateCreatePayload(
          manager,
          businessId,
          config,
          {
            voucherNumber: voucher.voucherNumber,
            paymentMethod: voucher.paymentMethod,
            paymentDate: voucher.paymentDate,
            paymentAmount: voucher.paymentAmount,
            loanId: voucher.loanId!,
            accId: voucher.accId!,
          },
          { excludeVoucherId: voucher.id },
        );
      } else if (config.referenceType === 'LOAN_PAYMENT_VOUCHER') {
        await this.validateCreatePayload(
          manager,
          businessId,
          config,
          {
            voucherNumber: voucher.voucherNumber,
            paymentMethod: voucher.paymentMethod,
            paymentDate: voucher.paymentDate,
            paymentAmount: voucher.paymentAmount,
            loanId: voucher.loanId!,
            accId: voucher.accId!,
            principalAmount: voucher.principalAmount ?? 0,
            interestAmount: voucher.interestAmount ?? 0,
            feeAmount: voucher.feeAmount ?? 0,
            penaltyAmount: voucher.penaltyAmount ?? 0,
          },
          { excludeVoucherId: voucher.id },
        );
      } else if (config.referenceType === 'COMMITTEE_RECEIPT_VOUCHER') {
        await this.validateCreatePayload(
          manager,
          businessId,
          config,
          {
            voucherNumber: voucher.voucherNumber,
            paymentMethod: voucher.paymentMethod,
            paymentDate: voucher.paymentDate,
            paymentAmount: voucher.paymentAmount,
            committeeId: voucher.committeeId!,
            accId: voucher.accId!,
          },
          { excludeVoucherId: voucher.id },
        );
      } else if (config.referenceType === 'COMMITTEE_PAYMENT_VOUCHER') {
        await this.validateCreatePayload(
          manager,
          businessId,
          config,
          {
            voucherNumber: voucher.voucherNumber,
            paymentMethod: voucher.paymentMethod,
            paymentDate: voucher.paymentDate,
            paymentAmount: voucher.paymentAmount,
            committeeId: voucher.committeeId!,
            committeeInstalmentId: voucher.committeeInstalmentId!,
            accId: voucher.accId!,
          },
          { excludeVoucherId: voucher.id },
        );
      }

      voucher.status = VoucherStatus.PAID;
      const saved = await this.getRepo(manager, config.entity).save(voucher);
      await this.postApprovalJournal(
        manager,
        businessId,
        config,
        saved,
        partyLedgerAccountId,
      );
      await this.syncCommitteePaymentProfit(manager, config, [saved]);
      return saved;
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: userId,
      businessId,
      action: `${config.activityKey}_APPROVED`,
      description: `${config.activityKey} ${approved.voucherNumber} approved`,
      metadata: { voucherId: approved.id },
    });

    return approved;
  }

  private supportsSuperAdminCancelPaid(config: VoucherConfig<VoucherEntity>): boolean {
    return (
      config.activityKey === 'SALE_VOUCHER' ||
      config.activityKey === 'PURCHASE_VOUCHER'
    );
  }

  async cancel<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    id: string,
    userId: string,
  ) {
    const actor = await tenantDb.getRepository(User).findOne({
      where: { id: userId },
      select: ['id', 'isSuperAdmin'],
    });
    const isSuperAdmin = Boolean(actor?.isSuperAdmin);
    const allowPaidCancel =
      isSuperAdmin && this.supportsSuperAdminCancelPaid(config);

    const cancelled = await tenantDb.transaction(async (manager) => {
      const voucher = await this.findVoucherOrThrow(
        manager.connection,
        businessId,
        config,
        { id },
      );

      if (voucher.status === VoucherStatus.CANCELLED) {
        throw new BadRequestException('Cancelled vouchers cannot be cancelled');
      }

      let ledgerReversed = false;
      if (voucher.status === VoucherStatus.PAID) {
        if (!allowPaidCancel) {
          throw new BadRequestException('Paid vouchers cannot be cancelled');
        }

        await this.transactionService.deleteLedgerEntriesByReference(manager, {
          businessId,
          referenceType: this.resolveJournalReferenceType(config, voucher),
          referenceId: voucher.id,
        });
        ledgerReversed = true;
      }

      voucher.status = VoucherStatus.CANCELLED;
      const saved = await this.getRepo(manager, config.entity).save(voucher);
      await this.syncCommitteePaymentProfit(manager, config, [saved]);
      return { saved, ledgerReversed };
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: userId,
      businessId,
      action: `${config.activityKey}_CANCELLED`,
      description: cancelled.ledgerReversed
        ? `${config.activityKey} ${cancelled.saved.voucherNumber} cancelled (paid — ledger reversed by super admin)`
        : `${config.activityKey} ${cancelled.saved.voucherNumber} cancelled`,
      metadata: {
        voucherId: cancelled.saved.id,
        ledgerReversed: cancelled.ledgerReversed,
        cancelledBySuperAdmin: cancelled.ledgerReversed,
      },
    });

    return cancelled.saved;
  }

  async delete<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    id: string,
    userId: string,
  ) {
    const deleted = await tenantDb.transaction(async (manager) =>
      this.deleteInManager(manager, businessId, config, id),
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: userId,
      businessId,
      action: `${config.activityKey}_DELETED`,
      description: `${config.activityKey} ${deleted.voucherNumber} deleted`,
      metadata: {
        voucherId: deleted.id,
        wasApproved: deleted.status === VoucherStatus.PAID,
      },
    });

    return {
      message: `${config.activityKey} deleted`,
      data: { id: deleted.id, voucherNumber: deleted.voucherNumber },
    };
  }

  async deleteInManager<T extends VoucherEntity>(
    manager: EntityManager,
    businessId: string,
    config: VoucherConfig<T>,
    id: string,
  ): Promise<T> {
    const voucher = await this.findVoucherOrThrow(
      manager,
      businessId,
      config,
      { id },
    );

    if (voucher.status === VoucherStatus.PAID) {
      await this.transactionService.deleteLedgerEntriesByReference(manager, {
        businessId,
        referenceType: this.resolveJournalReferenceType(config, voucher),
        referenceId: voucher.id,
      });
    }

    await this.getRepo(manager, config.entity).delete(voucher.id);
    return voucher;
  }

  async reject<T extends VoucherEntity>(
    tenantDb: DataSource,
    businessId: string,
    config: VoucherConfig<T>,
    id: string,
    userId: string,
  ) {
    const rejected = await tenantDb.transaction(async (manager) => {
      const voucher = await this.findVoucherOrThrow(
        manager.connection,
        businessId,
        config,
        { id },
      );

      if (voucher.status === VoucherStatus.PAID) {
        throw new BadRequestException('Paid vouchers cannot be rejected');
      }
      if (voucher.status === VoucherStatus.CANCELLED) {
        throw new BadRequestException('Cancelled vouchers cannot be rejected');
      }

      voucher.status = VoucherStatus.CANCELLED;
      const saved = await this.getRepo(manager, config.entity).save(voucher);
      return saved;
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: userId,
      businessId,
      action: `${config.activityKey}_REJECTED`,
      description: `${config.activityKey} ${rejected.voucherNumber} rejected`,
      metadata: { voucherId: rejected.id },
    });

    return {
      message: `${config.activityKey} rejected`,
      data: { id: rejected.id, voucherNumber: rejected.voucherNumber },
    };
  }
}
