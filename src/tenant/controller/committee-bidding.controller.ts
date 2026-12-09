import {
  Body,
  Controller,
  Delete,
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
import { CommitteeBiddingService } from '../service/committee-bidding.service';
import { CreateCommitteeBiddingDto } from '../dto/committee/create-committee-bidding.dto';
import { UpdateCommitteeBiddingDto } from '../dto/committee/update-committee-bidding.dto';

@Controller('tenant/committee-biddings')
@UseGuards(
  TenantJwtAuthGuard,
  TenantJwtGuard,
  TenantConnectionGuard,
  TenantBusinessAccessGuard,
  TenantPermissionGuard,
)
export class CommitteeBiddingController {
  constructor(
    private readonly committeeBiddingService: CommitteeBiddingService,
  ) {}

  @Get()
  @RequirePermissions('LIST_COMMITTEE_BIDDING')
  list(
    @TenantConnection() tenantDb: DataSource,
    @Req() req: Request,
    @Query('committeeId', ParseUUIDPipe) committeeId: string,
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 20,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeBiddingService.list(
      tenantDb,
      user.businessId,
      {
        committeeId,
        page: Number(page),
        limit: Number(limit),
      },
      user.userId,
    );
  }

  @Get(':id')
  @RequirePermissions('VIEW_COMMITTEE_BIDDING')
  view(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeBiddingService.view(
      tenantDb,
      user.businessId,
      id,
      user.userId,
    );
  }

  @Post('create')
  @RequirePermissions('CREATE_COMMITTEE_BIDDING')
  create(
    @TenantConnection() tenantDb: DataSource,
    @Body() dto: CreateCommitteeBiddingDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeBiddingService.create(
      tenantDb,
      user.businessId,
      dto,
      user.userId,
    );
  }

  @Put('update/:id')
  @RequirePermissions('UPDATE_COMMITTEE_BIDDING')
  edit(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCommitteeBiddingDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeBiddingService.edit(
      tenantDb,
      user.businessId,
      id,
      dto,
      user.userId,
    );
  }

  @Delete(':id')
  @RequirePermissions('DELETE_COMMITTEE_BIDDING')
  remove(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeBiddingService.remove(
      tenantDb,
      user.businessId,
      id,
      user.userId,
    );
  }
}
