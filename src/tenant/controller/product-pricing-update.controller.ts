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
import {
  TenantCode,
  TenantConnection,
} from 'src/common/tenant/tenant-connection.decorator';
import type { TenantRequestUser } from 'src/auth/tenant-jwt.strategy';
import { ProductPricingUpdateStatus } from 'src/tenant-db/entities/product-pricing-update.entity';
import { ProductPricingUpdateService } from '../service/inventory/product-pricing-update.service';
import { CreateProductPricingUpdateDto } from '../dto/product-pricing-update/create-product-pricing-update.dto';
import { UpdateProductPricingUpdateDto } from '../dto/product-pricing-update/update-product-pricing-update.dto';

@Controller('tenant/product-pricing-updates')
@UseGuards(
  TenantJwtAuthGuard,
  TenantJwtGuard,
  TenantConnectionGuard,
  TenantBusinessAccessGuard,
  TenantPermissionGuard,
)
export class ProductPricingUpdateController {
  constructor(
    private readonly productPricingUpdateService: ProductPricingUpdateService,
  ) {}

  @Post('create')
  @RequirePermissions('CREATE_PRODUCT_PRICING_UPDATE')
  create(
    @TenantConnection() tenantDb: DataSource,
    @Body() dto: CreateProductPricingUpdateDto,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.productPricingUpdateService.create(
      tenantDb,
      user.businessId,
      dto,
      user.userId,
    );
  }

  @Post('create-and-approve')
  @RequirePermissions('APPROVE_PRODUCT_PRICING_UPDATE')
  createAndApprove(
    @TenantConnection() tenantDb: DataSource,
    @Body() dto: CreateProductPricingUpdateDto,
    @Req() req: Request,
    @TenantCode() tenantCode: string,
  ) {
    const user = req.user as TenantRequestUser;
    return this.productPricingUpdateService.createAndApprove(
      tenantDb,
      user.businessId,
      dto,
      user,
      tenantCode,
    );
  }

  @Get()
  @RequirePermissions('LIST_PRODUCT_PRICING_UPDATE')
  list(
    @TenantConnection() tenantDb: DataSource,
    @Req() req: Request,
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 10,
    @Query('search') search?: string,
    @Query('status') status?: ProductPricingUpdateStatus,
  ) {
    const user = req.user as TenantRequestUser;
    return this.productPricingUpdateService.list(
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

  @Get(':id')
  @RequirePermissions('VIEW_PRODUCT_PRICING_UPDATE')
  view(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
  ) {
    const user = req.user as TenantRequestUser;
    return this.productPricingUpdateService.view(
      tenantDb,
      user.businessId,
      id,
      user.userId,
    );
  }

  @Put('update/:id')
  @RequirePermissions('UPDATE_PRODUCT_PRICING_UPDATE')
  edit(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductPricingUpdateDto,
    @Req() req: Request,
    @TenantCode() tenantCode: string,
  ) {
    const user = req.user as TenantRequestUser;
    return this.productPricingUpdateService.edit(
      tenantDb,
      user.businessId,
      id,
      dto,
      user.userId,
      tenantCode,
    );
  }

  @Delete(':id')
  @RequirePermissions('DELETE_PRODUCT_PRICING_UPDATE')
  delete(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @TenantCode() tenantCode: string,
  ) {
    const user = req.user as TenantRequestUser;
    return this.productPricingUpdateService.delete(
      tenantDb,
      user.businessId,
      id,
      user.userId,
      tenantCode,
    );
  }

  @Post('approve/:id')
  @RequirePermissions('APPROVE_PRODUCT_PRICING_UPDATE')
  approve(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @TenantCode() tenantCode: string,
  ) {
    const user = req.user as TenantRequestUser;
    return this.productPricingUpdateService.approve(
      tenantDb,
      user.businessId,
      id,
      user,
      tenantCode,
    );
  }

  @Post('reject/:id')
  @RequirePermissions('REJECT_PRODUCT_PRICING_UPDATE')
  reject(
    @TenantConnection() tenantDb: DataSource,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @TenantCode() tenantCode: string,
  ) {
    const user = req.user as TenantRequestUser;
    return this.productPricingUpdateService.reject(
      tenantDb,
      user.businessId,
      id,
      user.userId,
      tenantCode,
    );
  }
}
