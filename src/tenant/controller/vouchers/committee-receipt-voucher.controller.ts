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
import { CommitteeReceiptVoucherService } from '../../service/vouchers/committee-receipt-voucher.service';
import {
  CreateCommitteeReceiptVouchersDto,
  UpdateCommitteeReceiptVoucherDto,
} from '../../dto/voucher/committee-receipt-voucher.dto';

@Controller('tenant/committee-receipt-vouchers')
@UseGuards(
  TenantJwtAuthGuard,
  TenantJwtGuard,
  TenantConnectionGuard,
  TenantBusinessAccessGuard,
  TenantPermissionGuard,
)
export class CommitteeReceiptVoucherController {
  constructor(
    private readonly committeeReceiptVoucherService: CommitteeReceiptVoucherService,
  ) {}

  @Post('create')
  @RequirePermissions('CREATE_COMMITTEE_RECEIPT_VOUCHER')
  create(
    @TenantConnection() tenantDb: DataSource,
    @Body() dto: CreateCommitteeReceiptVouchersDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeReceiptVoucherService.create(
      tenantDb,
      user.businessId!,
      dto.vouchers,
      user.userId,
    );
  }

  @Post('create-and-approve')
  @RequirePermissions('APPROVE_COMMITTEE_RECEIPT_VOUCHER')
  createAndApprove(
    @TenantConnection() tenantDb: DataSource,
    @Body() dto: CreateCommitteeReceiptVouchersDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeReceiptVoucherService.createAndApprove(
      tenantDb,
      user.businessId!,
      dto.vouchers,
      user.userId,
    );
  }

  @Get()
  @RequirePermissions('LIST_COMMITTEE_RECEIPT_VOUCHER')
  list(
    @TenantConnection() tenantDb: DataSource,
    @Req() req: Request,
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 10,
    @Query('search') search?: string,
    @Query('status') status?: VoucherStatus,
    @Query('committeeId') committeeId?: string,
    @Query('committeeBiddingId') committeeBiddingId?: string,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeReceiptVoucherService.list(
      tenantDb,
      user.businessId!,
      {
        page: Number(page),
        limit: Number(limit),
        search,
        status,
        committeeId,
        committeeBiddingId,
      },
      user.userId,
    );
  }

  @Get(':id')
  @RequirePermissions('VIEW_COMMITTEE_RECEIPT_VOUCHER')
  getById(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeReceiptVoucherService.getById(
      tenantDb,
      user.businessId!,
      id,
      user.userId,
    );
  }

  @Put('update/:id')
  @RequirePermissions('UPDATE_COMMITTEE_RECEIPT_VOUCHER')
  edit(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCommitteeReceiptVoucherDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeReceiptVoucherService.edit(
      tenantDb,
      user.businessId!,
      id,
      dto,
      user.userId,
    );
  }

  @Put('update-approved/:id')
  @RequirePermissions('EDIT_APPROVED_COMMITTEE_RECEIPT_VOUCHER')
  editApproved(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCommitteeReceiptVoucherDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeReceiptVoucherService.editApproved(
      tenantDb,
      user.businessId!,
      id,
      dto,
      user.userId,
    );
  }

  @Put('approve/:id')
  @RequirePermissions('APPROVE_COMMITTEE_RECEIPT_VOUCHER')
  approve(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeReceiptVoucherService.approve(
      tenantDb,
      user.businessId!,
      id,
      user.userId,
    );
  }

  @Put('cancel/:id')
  @RequirePermissions('CANCEL_COMMITTEE_RECEIPT_VOUCHER')
  cancel(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeReceiptVoucherService.cancel(
      tenantDb,
      user.businessId!,
      id,
      user.userId,
    );
  }
}
