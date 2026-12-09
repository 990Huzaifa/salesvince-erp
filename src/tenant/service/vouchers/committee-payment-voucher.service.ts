import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { VoucherOperationsService } from './voucher-operations.service';
import { COMMITTEE_PAYMENT_VOUCHER_CONFIG } from './voucher-configs';
import { VoucherListOptions } from './voucher.types';
import {
  CreateCommitteePaymentVoucherItemDto,
  UpdateCommitteePaymentVoucherDto,
} from '../../dto/voucher/committee-payment-voucher.dto';

@Injectable()
export class CommitteePaymentVoucherService {
  constructor(private readonly voucherOps: VoucherOperationsService) {}

  create(
    tenantDb: DataSource,
    businessId: string,
    items: CreateCommitteePaymentVoucherItemDto[],
    userId: string,
  ) {
    return this.voucherOps.create(
      tenantDb,
      businessId,
      COMMITTEE_PAYMENT_VOUCHER_CONFIG,
      items,
      userId,
    );
  }

  createAndApprove(
    tenantDb: DataSource,
    businessId: string,
    items: CreateCommitteePaymentVoucherItemDto[],
    userId: string,
  ) {
    return this.voucherOps.createAndApprove(
      tenantDb,
      businessId,
      COMMITTEE_PAYMENT_VOUCHER_CONFIG,
      items,
      userId,
    );
  }

  list(
    tenantDb: DataSource,
    businessId: string,
    options: VoucherListOptions,
    userId: string,
  ) {
    return this.voucherOps.list(
      tenantDb,
      businessId,
      COMMITTEE_PAYMENT_VOUCHER_CONFIG,
      options,
      userId,
    );
  }

  getById(tenantDb: DataSource, businessId: string, id: string, userId: string) {
    return this.voucherOps.getById(
      tenantDb,
      businessId,
      COMMITTEE_PAYMENT_VOUCHER_CONFIG,
      id,
      userId,
    );
  }

  edit(
    tenantDb: DataSource,
    businessId: string,
    id: string,
    dto: UpdateCommitteePaymentVoucherDto,
    userId: string,
  ) {
    return this.voucherOps.edit(
      tenantDb,
      businessId,
      COMMITTEE_PAYMENT_VOUCHER_CONFIG,
      id,
      dto,
      userId,
    );
  }

  editApproved(
    tenantDb: DataSource,
    businessId: string,
    id: string,
    dto: UpdateCommitteePaymentVoucherDto,
    userId: string,
  ) {
    return this.voucherOps.editApproved(
      tenantDb,
      businessId,
      COMMITTEE_PAYMENT_VOUCHER_CONFIG,
      id,
      dto,
      userId,
    );
  }

  approve(tenantDb: DataSource, businessId: string, id: string, userId: string) {
    return this.voucherOps.approve(
      tenantDb,
      businessId,
      COMMITTEE_PAYMENT_VOUCHER_CONFIG,
      id,
      userId,
    );
  }

  cancel(tenantDb: DataSource, businessId: string, id: string, userId: string) {
    return this.voucherOps.cancel(
      tenantDb,
      businessId,
      COMMITTEE_PAYMENT_VOUCHER_CONFIG,
      id,
      userId,
    );
  }
}
