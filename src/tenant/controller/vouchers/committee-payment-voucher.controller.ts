import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import { TenantJwtAuthGuard } from 'src/auth/tenant-jwt-auth.guard';
import { TenantBusinessAccessGuard } from 'src/auth/tenant-business-access.guard';
import { TenantPermissionGuard } from 'src/auth/tenant-permission.guard';
import { RequirePermissions } from 'src/auth/require-permission.decorator';
import { TenantConnectionGuard } from 'src/common/guards/tenant-connection.guard';
import { TenantJwtGuard } from 'src/common/guards/tenant-jwt.guard';
import { TenantConnection } from 'src/common/tenant/tenant-connection.decorator';
import type { TenantRequestUser } from 'src/auth/tenant-jwt.strategy';
import { VoucherStatus } from 'src/tenant-db/entities/voucher.entity';
import { CommitteePaymentVoucherService } from '../../service/vouchers/committee-payment-voucher.service';
import {
  CreateCommitteePaymentVouchersDto,
  UpdateCommitteePaymentVoucherDto,
} from '../../dto/voucher/committee-payment-voucher.dto';

@Controller('tenant/committee-payment-vouchers')
@UseGuards(
  TenantJwtAuthGuard,
  TenantJwtGuard,
  TenantConnectionGuard,
  TenantBusinessAccessGuard,
  TenantPermissionGuard,
)
export class CommitteePaymentVoucherController {
  constructor(
    private readonly committeePaymentVoucherService: CommitteePaymentVoucherService,
  ) {}

  @Post('create')
  @RequirePermissions('CREATE_COMMITTEE_PAYMENT_VOUCHER')
  create(
    @TenantConnection() tenantDb: DataSource,
    @Body() dto: CreateCommitteePaymentVouchersDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeePaymentVoucherService.create(
      tenantDb,
      user.businessId!,
      dto.vouchers,
      user.userId,
    );
  }

  @Post('create-and-approve')
  @RequirePermissions('APPROVE_COMMITTEE_PAYMENT_VOUCHER')
  createAndApprove(
    @TenantConnection() tenantDb: DataSource,
    @Body() dto: CreateCommitteePaymentVouchersDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeePaymentVoucherService.createAndApprove(
      tenantDb,
      user.businessId!,
      dto.vouchers,
      user.userId,
    );
  }

  @Get()
  @RequirePermissions('LIST_COMMITTEE_PAYMENT_VOUCHER')
  list(
    @TenantConnection() tenantDb: DataSource,
    @Req() req: Request,
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 10,
    @Query('search') search?: string,
    @Query('status') status?: VoucherStatus,
    @Query('committeeId') committeeId?: string,
    @Query('committeeInstalmentId') committeeInstalmentId?: string,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeePaymentVoucherService.list(
      tenantDb,
      user.businessId!,
      {
        page: Number(page),
        limit: Number(limit),
        search,
        status,
        committeeId,
        committeeInstalmentId,
      },
      user.userId,
    );
  }

  @Get(':id')
  @RequirePermissions('VIEW_COMMITTEE_PAYMENT_VOUCHER')
  getById(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeePaymentVoucherService.getById(
      tenantDb,
      user.businessId!,
      id,
      user.userId,
    );
  }

  @Put('update/:id')
  @RequirePermissions('UPDATE_COMMITTEE_PAYMENT_VOUCHER')
  edit(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCommitteePaymentVoucherDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeePaymentVoucherService.edit(
      tenantDb,
      user.businessId!,
      id,
      dto,
      user.userId,
    );
  }

  @Put('update-approved/:id')
  @RequirePermissions('EDIT_APPROVED_COMMITTEE_PAYMENT_VOUCHER')
  editApproved(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCommitteePaymentVoucherDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeePaymentVoucherService.editApproved(
      tenantDb,
      user.businessId!,
      id,
      dto,
      user.userId,
    );
  }

  @Put('approve/:id')
  @RequirePermissions('APPROVE_COMMITTEE_PAYMENT_VOUCHER')
  approve(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeePaymentVoucherService.approve(
      tenantDb,
      user.businessId!,
      id,
      user.userId,
    );
  }

  @Put('cancel/:id')
  @RequirePermissions('CANCEL_COMMITTEE_PAYMENT_VOUCHER')
  cancel(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeePaymentVoucherService.cancel(
      tenantDb,
      user.businessId!,
      id,
      user.userId,
    );
  }
}
