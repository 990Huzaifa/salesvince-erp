import {
  BadRequestException,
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
import { CommitteeStatus } from 'src/tenant-db/entities/committee.entity';
import { CommitteeService } from '../service/committee.service';
import { CreateCommitteeDto } from '../dto/committee/create-committee.dto';
import { UpdateCommitteeDto } from '../dto/committee/update-committee.dto';
import { UpdateCommitteeStatusDto } from '../dto/committee/update-committee-status.dto';
import { CommitteeLedgerQueryDto } from '../dto/committee/committee-ledger.query.dto';

@Controller('tenant/committees')
@UseGuards(
  TenantJwtAuthGuard,
  TenantJwtGuard,
  TenantConnectionGuard,
  TenantBusinessAccessGuard,
  TenantPermissionGuard,
)
export class CommitteeController {
  constructor(private readonly committeeService: CommitteeService) {}

  @Get()
  @RequirePermissions('LIST_COMMITTEE')
  list(
    @TenantConnection() tenantDb: DataSource,
    @Req() req: Request,
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 10,
    @Query('search') search?: string,
    @Query('status') status?: CommitteeStatus,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeService.list(
      tenantDb,
      user.businessId,
      {
        page: Number(page),
        limit: Number(limit),
        search,
        status,
      },
      user.userId,
    );
  }

  /**
   * Committee ledger by query filter (committeeId + date range).
   * Prefer this when the UI has a committee dropdown + date filters.
   */
  @Get('ledger')
  @RequirePermissions('VIEW_COMMITTEE')
  getLedgerByQuery(
    @TenantConnection() tenantDb: DataSource,
    @Req() req: Request,
    @Query() query: CommitteeLedgerQueryDto,
  ) {
    const user = req.user as TenantRequestUser;
    if (!query.committeeId) {
      throw new BadRequestException('committeeId is required');
    }
    return this.committeeService.getLedger(
      tenantDb,
      user.businessId,
      {
        committeeId: query.committeeId,
        startDate: query.startDate,
        endDate: query.endDate,
        search: query.search,
        page: query.page ?? 1,
        limit: query.per_page ?? query.limit ?? 20,
      },
      user.userId,
    );
  }

  @Get(':id/ledger')
  @RequirePermissions('VIEW_COMMITTEE')
  getLedgerById(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @Query() query: CommitteeLedgerQueryDto,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeService.getLedger(
      tenantDb,
      user.businessId,
      {
        committeeId: id,
        startDate: query.startDate,
        endDate: query.endDate,
        search: query.search,
        page: query.page ?? 1,
        limit: query.per_page ?? query.limit ?? 20,
      },
      user.userId,
    );
  }

  @Get(':id')
  @RequirePermissions('VIEW_COMMITTEE')
  view(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeService.view(
      tenantDb,
      user.businessId,
      id,
      user.userId,
    );
  }

  @Post('create')
  @RequirePermissions('CREATE_COMMITTEE')
  create(
    @TenantConnection() tenantDb: DataSource,
    @Body() dto: CreateCommitteeDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeService.create(
      tenantDb,
      user.businessId,
      dto,
      user.userId,
    );
  }

  @Put('update/:id')
  @RequirePermissions('UPDATE_COMMITTEE')
  edit(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCommitteeDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeService.edit(
      tenantDb,
      user.businessId,
      id,
      dto,
      user.userId,
    );
  }

  @Post('status-change/:id')
  @RequirePermissions('CLOSE_COMMITTEE')
  updateStatus(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCommitteeStatusDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeService.updateStatus(
      tenantDb,
      user.businessId,
      id,
      dto,
      user.userId,
    );
  }
}
