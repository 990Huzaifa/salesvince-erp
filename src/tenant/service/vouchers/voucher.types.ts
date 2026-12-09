import { EntityTarget, ObjectLiteral } from 'typeorm';
import { AccountTransactionReferenceType } from 'src/tenant-db/entities/transaction.entity';
import { JournalLineInput } from '../transaction.service';
import {
  PaymentMethod,
  VoucherStatus,
} from 'src/tenant-db/entities/voucher.entity';

/** Shared payment fields for create / full validation payloads. */
export type VoucherPaymentPayload = {
  /** Set by service on create; not accepted from API input. */
  voucherNumber?: string;
  paymentMethod: PaymentMethod | string;
  paymentDate: string | Date;
  paymentAmount: number;
  chequeNumber?: string;
  chequeDate?: string;
  remarks?: string;
};

export type PartyVoucherPayload = VoucherPaymentPayload & {
  partyId: string;
  accId: string;
  invoiceId?: string;
  /** Sale vouchers only — identifies prebooking vs normal receipt. */
  isPrebooking?: boolean;
};

export type ExpenseVoucherPayload = VoucherPaymentPayload & {
  expenseAccId: string;
  accId: string;
};

export type ContraVoucherPayload = VoucherPaymentPayload & {
  fromAccId: string;
  toAccId: string;
};

export type LoanReceiptVoucherPayload = VoucherPaymentPayload & {
  loanId: string;
  accId: string;
};

export type LoanPaymentVoucherPayload = VoucherPaymentPayload & {
  loanId: string;
  accId: string;
  principalAmount: number;
  interestAmount: number;
  feeAmount: number;
  penaltyAmount: number;
};

export type CommitteeReceiptVoucherPayload = VoucherPaymentPayload & {
  committeeId: string;
  committeeBiddingId: string;
  accId: string;
};

export type CommitteePaymentVoucherPayload = VoucherPaymentPayload & {
  committeeId: string;
  committeeInstalmentId: string;
  accId: string;
};

export type VoucherCreatePayload =
  | PartyVoucherPayload
  | ExpenseVoucherPayload
  | ContraVoucherPayload
  | LoanReceiptVoucherPayload
  | LoanPaymentVoucherPayload
  | CommitteeReceiptVoucherPayload
  | CommitteePaymentVoucherPayload;

/** API / service input before voucher number is assigned. */
export type VoucherCreateInput = Omit<VoucherCreatePayload, 'voucherNumber'>;

export type PartyVoucherImportInput = Omit<PartyVoucherPayload, 'voucherNumber'> & {
  voucherNumber: string;
};

export type ExpenseVoucherImportInput = Omit<ExpenseVoucherPayload, 'voucherNumber'> & {
  voucherNumber: string;
};

export type ContraVoucherImportInput = Omit<ContraVoucherPayload, 'voucherNumber'> & {
  voucherNumber: string;
};

export type LoanReceiptVoucherImportInput = Omit<
  LoanReceiptVoucherPayload,
  'voucherNumber'
> & {
  voucherNumber: string;
};

export type LoanPaymentVoucherImportInput = Omit<
  LoanPaymentVoucherPayload,
  'voucherNumber'
> & {
  voucherNumber: string;
};

export type CommitteeReceiptVoucherImportInput = Omit<
  CommitteeReceiptVoucherPayload,
  'voucherNumber'
> & {
  voucherNumber: string;
};

export type CommitteePaymentVoucherImportInput = Omit<
  CommitteePaymentVoucherPayload,
  'voucherNumber'
> & {
  voucherNumber: string;
};

/** Import input with an explicit voucher number from file. */
export type VoucherImportInput =
  | PartyVoucherImportInput
  | ExpenseVoucherImportInput
  | ContraVoucherImportInput
  | LoanReceiptVoucherImportInput
  | LoanPaymentVoucherImportInput
  | CommitteeReceiptVoucherImportInput
  | CommitteePaymentVoucherImportInput;

/** Partial update — all variant-specific fields optional in one flat shape. */
export type VoucherUpdatePayload = Partial<VoucherPaymentPayload> & {
  partyId?: string;
  accId?: string;
  invoiceId?: string;
  isPrebooking?: boolean;
  expenseAccId?: string;
  fromAccId?: string;
  toAccId?: string;
  loanId?: string;
  committeeId?: string;
  committeeInstalmentId?: string;
  committeeBiddingId?: string;
  principalAmount?: number;
  interestAmount?: number;
  feeAmount?: number;
  penaltyAmount?: number;
};

export type VoucherEntity = ObjectLiteral & {
  id: string;
  voucherNumber: string;
  paymentMethod: string;
  chequeNumber?: string | null;
  chequeDate?: Date | null;
  paymentDate: Date;
  paymentAmount: number;
  remarks?: string | null;
  createdBy?: string | null;
  status: VoucherStatus;
  partyId?: string;
  accId?: string;
  isPrebooking?: boolean;
  expenseAccId?: string;
  fromAccId?: string;
  toAccId?: string;
  invoiceId?: string | null;
  loanId?: string;
  committeeId?: string;
  committeeInstalmentId?: string;
  committeeBiddingId?: string;
  principalAmount?: number;
  interestAmount?: number;
  feeAmount?: number;
  penaltyAmount?: number;
};

export type VoucherListOptions = {
  page: number;
  limit: number;
  search?: string;
  status?: VoucherStatus;
  paymentMethod?: string;
  startDate?: string;
  endDate?: string;
  /** Sale vouchers only. */
  isPrebooking?: boolean;
  /** Committee payment/receipt vouchers. */
  committeeId?: string;
  committeeInstalmentId?: string;
  committeeBiddingId?: string;
};

export type VoucherConfig<T extends VoucherEntity> = {
  entity: EntityTarget<T>;
  referenceType: AccountTransactionReferenceType;
  activityKey: string;
  permissionKey: string;
  numberPrefix: string;
  hasParty: boolean;
  buildJournalLines: (voucher: T, partyLedgerAccountId?: string) => JournalLineInput[];
};
