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
import { CommitteeInstalmentService } from '../service/committee-instalment.service';
import { CreateCommitteeInstalmentDto } from '../dto/committee/create-committee-instalment.dto';
import { UpdateCommitteeInstalmentDto } from '../dto/committee/update-committee-instalment.dto';

@Controller('tenant/committee-instalments')
@UseGuards(
  TenantJwtAuthGuard,
  TenantJwtGuard,
  TenantConnectionGuard,
  TenantBusinessAccessGuard,
  TenantPermissionGuard,
)
export class CommitteeInstalmentController {
  constructor(
    private readonly committeeInstalmentService: CommitteeInstalmentService,
  ) {}

  @Get()
  @RequirePermissions('LIST_COMMITTEE_INSTALMENT')
  list(
    @TenantConnection() tenantDb: DataSource,
    @Req() req: Request,
    @Query('committeeId', ParseUUIDPipe) committeeId: string,
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 20,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeInstalmentService.list(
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
  @RequirePermissions('VIEW_COMMITTEE_INSTALMENT')
  view(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeInstalmentService.view(
      tenantDb,
      user.businessId,
      id,
      user.userId,
    );
  }

  @Post('create')
  @RequirePermissions('CREATE_COMMITTEE_INSTALMENT')
  create(
    @TenantConnection() tenantDb: DataSource,
    @Body() dto: CreateCommitteeInstalmentDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeInstalmentService.create(
      tenantDb,
      user.businessId,
      dto,
      user.userId,
    );
  }

  @Put('update/:id')
  @RequirePermissions('UPDATE_COMMITTEE_INSTALMENT')
  edit(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCommitteeInstalmentDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeInstalmentService.edit(
      tenantDb,
      user.businessId,
      id,
      dto,
      user.userId,
    );
  }

  @Delete(':id')
  @RequirePermissions('DELETE_COMMITTEE_INSTALMENT')
  remove(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.committeeInstalmentService.remove(
      tenantDb,
      user.businessId,
      id,
      user.userId,
    );
  }
}
