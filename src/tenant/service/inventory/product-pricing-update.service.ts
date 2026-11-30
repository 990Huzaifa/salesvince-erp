import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Brackets, DataSource, EntityManager } from 'typeorm';
import {
  ProductPricingUpdate,
  ProductPricingUpdateItem,
  ProductPricingUpdateStatus,
} from 'src/tenant-db/entities/product-pricing-update.entity';
import {
  Product,
  ProductPricing,
  ProductPricingType,
} from 'src/tenant-db/entities/product.entity';
import { CreateProductPricingUpdateDto } from '../../dto/product-pricing-update/create-product-pricing-update.dto';
import { UpdateProductPricingUpdateDto } from '../../dto/product-pricing-update/update-product-pricing-update.dto';
import { CreateProductPricingUpdateItemDto } from '../../dto/product-pricing-update/create-product-pricing-update-item.dto';
import { ActivityLogService } from '../activity-log.service';
import { NotificationService } from '../notification.service';
import { TenantJob, TenantJobService } from '../tenant-job.service';

const PRICING_UPDATE_NUMBER_PREFIX = 'PPU';

type ResolvedPricingUpdateLine = {
  productId: string;
  productPricingId: string;
  uomId: string;
  pricingType: ProductPricingType;
  purchaseUnitPrice: number;
  saleUnitMarginAmount: number;
  saleUnitMarginPercentage: number;
  purchasePercentage: number;
  salePercentage: number;
};

@Injectable()
export class ProductPricingUpdateService {
  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly tenantJobService: TenantJobService,
    private readonly notificationService: NotificationService,
  ) {}

  private assertBusinessId(businessId?: string): string {
    if (!businessId) {
      throw new BadRequestException('Business context is required');
    }
    return businessId;
  }

  private roundAmount(value: number): number {
    return Math.round(value * 100) / 100;
  }

  private normalizePricingValues(item: {
    pricingType: ProductPricingType;
    purchaseUnitPrice: number;
    saleUnitMarginAmount?: number;
    saleUnitMarginPercentage?: number;
    purchasePercentage?: number;
    salePercentage?: number;
  }) {
    const purchaseUnitPrice = this.roundAmount(Number(item.purchaseUnitPrice));
    if (Number.isNaN(purchaseUnitPrice) || purchaseUnitPrice < 0) {
      throw new BadRequestException('purchaseUnitPrice must be a valid number');
    }

    if (item.pricingType === ProductPricingType.BY_MARGIN) {
      return {
        pricingType: ProductPricingType.BY_MARGIN,
        purchaseUnitPrice,
        saleUnitMarginAmount: 0,
        saleUnitMarginPercentage: 0,
        purchasePercentage: this.roundAmount(Number(item.purchasePercentage ?? 0)),
        salePercentage: this.roundAmount(Number(item.salePercentage ?? 0)),
      };
    }

    return {
      pricingType: ProductPricingType.BY_AMOUNT,
      purchaseUnitPrice,
      saleUnitMarginAmount: this.roundAmount(
        Number(item.saleUnitMarginAmount ?? 0),
      ),
      saleUnitMarginPercentage: this.roundAmount(
        Number(item.saleUnitMarginPercentage ?? 0),
      ),
      purchasePercentage: 0,
      salePercentage: 0,
    };
  }

  private assertPendingStatus(doc: ProductPricingUpdate): void {
    if (doc.status !== ProductPricingUpdateStatus.PENDING) {
      throw new BadRequestException(
        'Only pending product pricing updates can be modified',
      );
    }
  }

  private isApprovalInProgress(
    doc: ProductPricingUpdate,
    tenantCode?: string,
    userId?: string,
  ): boolean {
    if (
      doc.status !== ProductPricingUpdateStatus.PENDING ||
      !doc.jobId ||
      doc.failureReason
    ) {
      return false;
    }

    if (!tenantCode || !userId) {
      return true;
    }

    try {
      const job = this.tenantJobService.getJobById(
        doc.jobId,
        tenantCode,
        userId,
      );
      return job.status === 'queued' || job.status === 'processing';
    } catch {
      return false;
    }
  }

  private assertNotApproving(
    doc: ProductPricingUpdate,
    tenantCode?: string,
    userId?: string,
  ): void {
    if (this.isApprovalInProgress(doc, tenantCode, userId)) {
      throw new BadRequestException(
        'Product pricing update approval is in progress',
      );
    }
  }

  private mapItem(item: ProductPricingUpdateItem) {
    return {
      id: item.id,
      pricingUpdateId: item.pricingUpdateId,
      productId: item.productId,
      pricingId: item.productPricingId,
      uomId: item.uomId,
      pricingType: item.pricingType,
      purchaseUnitPrice: Number(item.purchaseUnitPrice),
      saleUnitMarginAmount: Number(item.saleUnitMarginAmount),
      saleUnitMarginPercentage: Number(item.saleUnitMarginPercentage),
      purchasePercentage: Number(item.purchasePercentage),
      salePercentage: Number(item.salePercentage),
      product: item.product
        ? {
            id: item.product.id,
            name: item.product.name,
            skuCode: item.product.skuCode,
            barcode: item.product.barcode,
          }
        : undefined,
      productName: item.product?.name,
      productSku: item.product?.skuCode,
      uom: item.uom
        ? { id: item.uom.id, name: item.uom.name }
        : undefined,
      uomName: item.uom?.name,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  }

  private mapProductsSummary(items: ProductPricingUpdateItem[] = []) {
    const count = items.length;
    const firstName = items[0]?.product?.name ?? null;
    if (!count) {
      return { count: 0, label: '0 products' };
    }
    if (count === 1) {
      return {
        count,
        label: firstName ? `1 - ${firstName}` : '1 product',
      };
    }
    return {
      count,
      label: firstName ? `${count} - ${firstName} +` : `${count} products`,
    };
  }

  private mapUpdate(doc: ProductPricingUpdate) {
    const items = doc.items ?? [];
    return {
      id: doc.id,
      businessId: doc.businessId,
      code: doc.pricingUpdateNumber,
      pricingUpdateNumber: doc.pricingUpdateNumber,
      effectiveDate: doc.effectiveDate,
      remarks: doc.remarks,
      createdBy: doc.createdBy,
      status: doc.status,
      jobId: doc.jobId,
      failureReason: doc.failureReason,
      approvalInProgress: this.isApprovalInProgress(doc),
      productsSummary: this.mapProductsSummary(items),
      items: items.map((item) => this.mapItem(item)),
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }

  private async generatePricingUpdateNumber(
    repositorySource: DataSource | EntityManager,
  ): Promise<string> {
    const last = await repositorySource
      .getRepository(ProductPricingUpdate)
      .createQueryBuilder('ppu')
      .where('ppu.pricingUpdateNumber LIKE :prefix', {
        prefix: `${PRICING_UPDATE_NUMBER_PREFIX}-%`,
      })
      .orderBy('ppu.pricingUpdateNumber', 'DESC')
      .getOne();

    let next = 1;
    if (last) {
      const suffix = last.pricingUpdateNumber.replace(
        `${PRICING_UPDATE_NUMBER_PREFIX}-`,
        '',
      );
      next = (parseInt(suffix, 10) || 0) + 1;
    }

    return `${PRICING_UPDATE_NUMBER_PREFIX}-${String(next).padStart(5, '0')}`;
  }

  private async resolveItems(
    manager: EntityManager,
    businessId: string,
    items: CreateProductPricingUpdateItemDto[],
  ): Promise<ResolvedPricingUpdateLine[]> {
    if (!items?.length) {
      throw new BadRequestException('At least one pricing update item is required');
    }

    const seenPricing = new Set<string>();
    const resolved: ResolvedPricingUpdateLine[] = [];

    for (const item of items) {
      const product = await manager.getRepository(Product).findOne({
        where: { id: item.productId, businessId, isDelete: false },
      });
      if (!product) {
        throw new NotFoundException(`Product ${item.productId} not found`);
      }
      if (!product.isActive) {
        throw new BadRequestException(`Product ${item.productId} is inactive`);
      }

      const pricing = await manager.getRepository(ProductPricing).findOne({
        where: { id: item.pricingId, productId: item.productId },
        relations: ['uom'],
      });
      if (!pricing) {
        throw new NotFoundException(
          `Pricing ${item.pricingId} not found for product ${item.productId}`,
        );
      }

      if (pricing.uomId !== item.uomId) {
        throw new BadRequestException(
          `UOM ${item.uomId} does not match pricing ${item.pricingId}`,
        );
      }

      if (pricing.pricingType !== item.pricingType) {
        throw new BadRequestException(
          `pricingType must match product pricing (${pricing.pricingType})`,
        );
      }

      if (seenPricing.has(pricing.id)) {
        throw new BadRequestException(
          `Duplicate pricing line for pricing ${pricing.id}`,
        );
      }
      seenPricing.add(pricing.id);

      const normalized = this.normalizePricingValues(item);

      resolved.push({
        productId: item.productId,
        productPricingId: pricing.id,
        uomId: pricing.uomId,
        ...normalized,
      });
    }

    return resolved;
  }

  private async findUpdateForBusiness(
    tenantDb: DataSource | EntityManager,
    businessId: string,
    updateId: string,
    withRelations = true,
  ): Promise<ProductPricingUpdate> {
    const qb = tenantDb
      .getRepository(ProductPricingUpdate)
      .createQueryBuilder('ppu')
      .where('ppu.id = :updateId', { updateId })
      .andWhere('ppu.businessId = :businessId', { businessId })
      .andWhere('ppu.deletedAt IS NULL');

    if (withRelations) {
      qb.leftJoinAndSelect('ppu.items', 'items')
        .leftJoinAndSelect('items.product', 'product')
        .leftJoinAndSelect('items.uom', 'uom')
        .leftJoinAndSelect('items.productPricing', 'productPricing');
    }

    const doc = await qb.getOne();
    if (!doc) {
      throw new NotFoundException('Product pricing update not found');
    }

    return doc;
  }

  private async applyPricingUpdate(
    manager: EntityManager,
    doc: ProductPricingUpdate,
  ): Promise<void> {
    const items = doc.items ?? [];
    if (!items.length) {
      throw new BadRequestException(
        'Product pricing update must have at least one item to approve',
      );
    }

    const pricingRepo = manager.getRepository(ProductPricing);

    for (const item of items) {
      const pricing = await pricingRepo.findOne({
        where: {
          id: item.productPricingId,
          productId: item.productId,
        },
        relations: ['product'],
      });

      if (!pricing || pricing.product?.businessId !== doc.businessId) {
        throw new NotFoundException(
          `Pricing ${item.productPricingId} not found for product ${item.productId}`,
        );
      }

      if (pricing.uomId !== item.uomId) {
        throw new BadRequestException(
          `Pricing ${item.productPricingId} UOM mismatch during approve`,
        );
      }

      const normalized = this.normalizePricingValues({
        pricingType: item.pricingType,
        purchaseUnitPrice: Number(item.purchaseUnitPrice),
        saleUnitMarginAmount: Number(item.saleUnitMarginAmount),
        saleUnitMarginPercentage: Number(item.saleUnitMarginPercentage),
        purchasePercentage: Number(item.purchasePercentage),
        salePercentage: Number(item.salePercentage),
      });

      pricing.pricingType = normalized.pricingType;
      pricing.purchaseUnitPrice = normalized.purchaseUnitPrice;
      pricing.saleUnitMarginAmount = normalized.saleUnitMarginAmount;
      pricing.saleUnitMarginPercentage = normalized.saleUnitMarginPercentage;
      pricing.purchasePercentage = normalized.purchasePercentage;
      pricing.salePercentage = normalized.salePercentage;

      await pricingRepo.save(pricing);
    }
  }

  async create(
    tenantDb: DataSource,
    businessId: string | undefined,
    dto: CreateProductPricingUpdateDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);

    const created = await tenantDb.transaction(async (manager) => {
      const resolvedItems = await this.resolveItems(
        manager,
        scopedBusinessId,
        dto.items,
      );

      const pricingUpdateNumber =
        await this.generatePricingUpdateNumber(manager);

      const doc = manager.getRepository(ProductPricingUpdate).create({
        businessId: scopedBusinessId,
        pricingUpdateNumber,
        effectiveDate: new Date(dto.effectiveDate),
        remarks: dto.remarks?.trim() || null,
        createdBy: actorUserId,
        status: ProductPricingUpdateStatus.PENDING,
        jobId: null,
        failureReason: null,
      });

      const saved = await manager.getRepository(ProductPricingUpdate).save(doc);

      const itemEntities = resolvedItems.map((line) =>
        manager.getRepository(ProductPricingUpdateItem).create({
          pricingUpdateId: saved.id,
          productId: line.productId,
          productPricingId: line.productPricingId,
          uomId: line.uomId,
          pricingType: line.pricingType,
          purchaseUnitPrice: line.purchaseUnitPrice,
          saleUnitMarginAmount: line.saleUnitMarginAmount,
          saleUnitMarginPercentage: line.saleUnitMarginPercentage,
          purchasePercentage: line.purchasePercentage,
          salePercentage: line.salePercentage,
        }),
      );
      await manager.getRepository(ProductPricingUpdateItem).save(itemEntities);

      return this.findUpdateForBusiness(manager, scopedBusinessId, saved.id);
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'PRODUCT_PRICING_UPDATE_CREATED',
      description: `Product pricing update ${created.pricingUpdateNumber} created`,
      metadata: { productPricingUpdateId: created.id },
    });

    return { data: this.mapUpdate(created) };
  }

  async list(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: {
      page: number;
      limit: number;
      search?: string;
      status?: ProductPricingUpdateStatus;
    },
    _actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const page = Math.max(1, options.page);
    const limit = Math.max(1, Math.min(100, options.limit));
    const skip = (page - 1) * limit;

    const qb = tenantDb
      .getRepository(ProductPricingUpdate)
      .createQueryBuilder('ppu')
      .leftJoinAndSelect('ppu.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .leftJoinAndSelect('items.uom', 'uom')
      .where('ppu.businessId = :businessId', { businessId: scopedBusinessId })
      .andWhere('ppu.deletedAt IS NULL');

    if (options.status) {
      qb.andWhere('ppu.status = :status', { status: options.status });
    }

    if (options.search?.trim()) {
      const search = `%${options.search.trim()}%`;
      qb.andWhere(
        new Brackets((where) => {
          where
            .where('ppu.pricingUpdateNumber ILIKE :search', { search })
            .orWhere('ppu.remarks ILIKE :search', { search })
            .orWhere('ppu.status::text ILIKE :search', { search })
            .orWhere('product.name ILIKE :search', { search })
            .orWhere('product.skuCode ILIKE :search', { search });
        }),
      );
    }

    qb.orderBy('ppu.effectiveDate', 'DESC')
      .addOrderBy('ppu.createdAt', 'DESC')
      .skip(skip)
      .take(limit);

    const [rows, total] = await qb.getManyAndCount();

    return {
      data: rows.map((row) => this.mapUpdate(row)),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async view(
    tenantDb: DataSource,
    businessId: string | undefined,
    updateId: string,
    _actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const doc = await this.findUpdateForBusiness(
      tenantDb,
      scopedBusinessId,
      updateId,
    );
    return { data: this.mapUpdate(doc) };
  }

  async edit(
    tenantDb: DataSource,
    businessId: string | undefined,
    updateId: string,
    dto: UpdateProductPricingUpdateDto,
    actorUserId: string,
    tenantCode?: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);

    const updated = await tenantDb.transaction(async (manager) => {
      const doc = await this.findUpdateForBusiness(
        manager,
        scopedBusinessId,
        updateId,
      );
      this.assertPendingStatus(doc);
      this.assertNotApproving(doc, tenantCode, actorUserId);

      if (dto.effectiveDate !== undefined) {
        doc.effectiveDate = new Date(dto.effectiveDate);
      }
      if (dto.remarks !== undefined) {
        doc.remarks = dto.remarks?.trim() || null;
      }

      if (dto.items) {
        const resolvedItems = await this.resolveItems(
          manager,
          scopedBusinessId,
          dto.items,
        );

        await manager.getRepository(ProductPricingUpdateItem).delete({
          pricingUpdateId: doc.id,
        });

        const itemEntities = resolvedItems.map((line) =>
          manager.getRepository(ProductPricingUpdateItem).create({
            pricingUpdateId: doc.id,
            productId: line.productId,
            productPricingId: line.productPricingId,
            uomId: line.uomId,
            pricingType: line.pricingType,
            purchaseUnitPrice: line.purchaseUnitPrice,
            saleUnitMarginAmount: line.saleUnitMarginAmount,
            saleUnitMarginPercentage: line.saleUnitMarginPercentage,
            purchasePercentage: line.purchasePercentage,
            salePercentage: line.salePercentage,
          }),
        );
        await manager.getRepository(ProductPricingUpdateItem).save(itemEntities);
      }

      doc.jobId = null;
      doc.failureReason = null;
      await manager.getRepository(ProductPricingUpdate).save(doc);

      return this.findUpdateForBusiness(manager, scopedBusinessId, doc.id);
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'PRODUCT_PRICING_UPDATE_UPDATED',
      description: `Product pricing update ${updated.pricingUpdateNumber} updated`,
      metadata: { productPricingUpdateId: updated.id },
    });

    return { data: this.mapUpdate(updated) };
  }

  async delete(
    tenantDb: DataSource,
    businessId: string | undefined,
    updateId: string,
    actorUserId: string,
    tenantCode?: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const doc = await this.findUpdateForBusiness(
      tenantDb,
      scopedBusinessId,
      updateId,
    );
    this.assertPendingStatus(doc);
    this.assertNotApproving(doc, tenantCode, actorUserId);

    await tenantDb.getRepository(ProductPricingUpdate).softDelete(doc.id);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'PRODUCT_PRICING_UPDATE_DELETED',
      description: `Product pricing update ${doc.pricingUpdateNumber} deleted`,
      metadata: { productPricingUpdateId: doc.id },
    });

    return {
      message: 'Product pricing update deleted',
      data: { id: doc.id, code: doc.pricingUpdateNumber },
    };
  }

  async reject(
    tenantDb: DataSource,
    businessId: string | undefined,
    updateId: string,
    actorUserId: string,
    tenantCode?: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const doc = await this.findUpdateForBusiness(
      tenantDb,
      scopedBusinessId,
      updateId,
    );
    this.assertPendingStatus(doc);
    this.assertNotApproving(doc, tenantCode, actorUserId);

    doc.status = ProductPricingUpdateStatus.REJECTED;
    doc.jobId = null;
    doc.failureReason = null;
    await tenantDb.getRepository(ProductPricingUpdate).save(doc);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'PRODUCT_PRICING_UPDATE_REJECTED',
      description: `Product pricing update ${doc.pricingUpdateNumber} rejected`,
      metadata: { productPricingUpdateId: doc.id },
    });

    return {
      message: 'Product pricing update rejected',
      data: {
        id: doc.id,
        code: doc.pricingUpdateNumber,
        status: doc.status,
      },
    };
  }

  private async notifyJobCompletion(
    tenantDb: DataSource,
    job: TenantJob,
    user: { userId: string; businessId: string },
    tenantCode: string,
    status: 'completed' | 'failed',
    title: string,
  ) {
    const message =
      status === 'completed'
        ? `Finished. Success: ${job.inserted}, Failed: ${job.failed}, Total: ${job.totalRows}`
        : `Job failed for ${job.fileName}. Please review logs.`;

    await this.notificationService.createNotification(
      tenantDb,
      {
        userId: user.userId,
        businessId: user.businessId,
        title,
        message,
        type: 'product_pricing_update_job',
      },
      tenantCode,
      {
        job: {
          id: job.id,
          jobType: job.jobType,
          status,
          fileName: job.fileName,
          totalRows: job.totalRows,
          inserted: job.inserted,
          failed: job.failed,
          completedAt: job.completedAt,
          logs: job.logs,
        },
      },
    );
  }

  private async processApproveJob(
    tenantDb: DataSource,
    jobId: string,
    updateId: string,
    user: { userId: string; businessId: string },
    tenantCode: string,
  ) {
    this.tenantJobService.startJob(jobId);

    try {
      const approved = await tenantDb.transaction(async (manager) => {
        const doc = await this.findUpdateForBusiness(
          manager,
          user.businessId,
          updateId,
        );

        if (doc.status === ProductPricingUpdateStatus.APPROVED) {
          return doc;
        }

        if (doc.status !== ProductPricingUpdateStatus.PENDING) {
          throw new BadRequestException(
            'Product pricing update is not ready for approval processing',
          );
        }

        await this.applyPricingUpdate(manager, doc);
        doc.status = ProductPricingUpdateStatus.APPROVED;
        doc.failureReason = null;
        await manager.getRepository(ProductPricingUpdate).save(doc);
        return this.findUpdateForBusiness(manager, user.businessId, doc.id);
      });

      this.tenantJobService.appendLog(jobId, {
        row: 1,
        name: approved.pricingUpdateNumber,
        status: 'success',
        metadata: { productPricingUpdateId: approved.id },
      });

      const completedJob = this.tenantJobService.completeJob(jobId);

      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: user.userId,
        businessId: user.businessId,
        action: 'PRODUCT_PRICING_UPDATE_APPROVED',
        description: `Product pricing update ${approved.pricingUpdateNumber} approved`,
        metadata: {
          productPricingUpdateId: approved.id,
          jobId,
        },
      });

      await this.notifyJobCompletion(
        tenantDb,
        completedJob,
        user,
        tenantCode,
        'completed',
        'Product pricing update approval completed',
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown approval failure';

      await tenantDb.getRepository(ProductPricingUpdate).update(
        { id: updateId, businessId: user.businessId },
        {
          status: ProductPricingUpdateStatus.PENDING,
          failureReason: message,
        },
      );

      this.tenantJobService.appendLog(jobId, {
        row: 1,
        name: updateId,
        status: 'error',
        error: message,
      });
      this.tenantJobService.failJob(jobId);

      const failedJob = this.tenantJobService.getJobById(
        jobId,
        tenantCode,
        user.userId,
      );

      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: user.userId,
        businessId: user.businessId,
        action: 'PRODUCT_PRICING_UPDATE_APPROVE_FAILED',
        description: 'Product pricing update approval failed',
        metadata: { productPricingUpdateId: updateId, jobId, error: message },
      });

      await this.notifyJobCompletion(
        tenantDb,
        failedJob,
        user,
        tenantCode,
        'failed',
        'Product pricing update approval failed',
      );
    }
  }

  async approve(
    tenantDb: DataSource,
    businessId: string | undefined,
    updateId: string,
    user: { userId: string; businessId?: string },
    tenantCode: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const actor = { userId: user.userId, businessId: scopedBusinessId };

    const doc = await this.findUpdateForBusiness(
      tenantDb,
      scopedBusinessId,
      updateId,
    );

    if (doc.status === ProductPricingUpdateStatus.APPROVED) {
      return {
        message: 'Product pricing update is already approved',
        data: this.mapUpdate(doc),
      };
    }

    if (this.isApprovalInProgress(doc, tenantCode, actor.userId)) {
      return {
        message: 'Product pricing update approval is already in progress',
        jobId: doc.jobId,
        status: 'processing',
        data: this.mapUpdate(doc),
      };
    }

    if (doc.status !== ProductPricingUpdateStatus.PENDING) {
      throw new BadRequestException(
        'Only pending product pricing updates can be approved',
      );
    }

    if (!(doc.items ?? []).length) {
      throw new BadRequestException(
        'Product pricing update must have at least one item to approve',
      );
    }

    const job = this.tenantJobService.createJob({
      tenantCode,
      businessId: scopedBusinessId,
      jobType: 'PRODUCT_PRICING_UPDATE_APPROVE',
      fileName: doc.pricingUpdateNumber,
      createdBy: actor.userId,
      totalRows: (doc.items ?? []).length,
    });

    doc.jobId = job.id;
    doc.failureReason = null;
    await tenantDb.getRepository(ProductPricingUpdate).save(doc);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actor.userId,
      businessId: scopedBusinessId,
      action: 'TENANT_JOB_STARTED',
      description: `Product pricing update approval started for ${doc.pricingUpdateNumber}`,
      metadata: {
        jobId: job.id,
        jobType: job.jobType,
        productPricingUpdateId: doc.id,
      },
    });

    void this.processApproveJob(
      tenantDb,
      job.id,
      doc.id,
      actor,
      tenantCode,
    );

    return {
      message: 'Product pricing update approval started',
      jobId: job.id,
      status: job.status,
      data: this.mapUpdate({
        ...doc,
        jobId: job.id,
        failureReason: null,
      }),
    };
  }

  async createAndApprove(
    tenantDb: DataSource,
    businessId: string | undefined,
    dto: CreateProductPricingUpdateDto,
    user: { userId: string; businessId?: string },
    tenantCode: string,
  ) {
    const created = await this.create(
      tenantDb,
      businessId,
      dto,
      user.userId,
    );
    return this.approve(
      tenantDb,
      businessId,
      created.data.id,
      user,
      tenantCode,
    );
  }
}
