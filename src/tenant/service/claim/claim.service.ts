import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import {
  Claim,
  ClaimAdvanceFlag,
  ClaimDiscardType,
  ClaimItem,
  ClaimItemUnitOutcome,
  ClaimSourceType,
  ClaimStatus,
} from 'src/tenant-db/entities/claim/claim.entity';
import { Party, PartyType } from 'src/tenant-db/entities/party.entity';
import { Product, ProductFlavour, Uom } from 'src/tenant-db/entities/product.entity';
import {
  SaleInvoice,
  SaleInvoiceItem,
} from 'src/tenant-db/entities/sale-invoice.entity';
import { isProductSaleItem } from 'src/tenant-db/entities/sale-item-type';
import { Warehouse } from 'src/tenant-db/entities/warehouse.entity';
import { CreateClaimDto } from '../../dto/claim/create-claim.dto';
import { CreateClaimItemDto } from '../../dto/claim/create-claim-item.dto';
import { DiscardClaimDto } from '../../dto/claim/discard-claim.dto';
import { ReceiveFromVendorDto } from '../../dto/claim/receive-from-vendor.dto';
import { ClaimVendorItemDecision } from '../../dto/claim/receive-from-vendor-item.dto';
import { SendToVendorDto } from '../../dto/claim/send-to-vendor.dto';
import { UpdateClaimDto } from '../../dto/claim/update-claim.dto';
import { ValidateClaimDto } from '../../dto/claim/validate-claim.dto';
import { ClaimFulfillmentType } from 'src/tenant-db/entities/claim/claim-fulfillments.entity';
import { ActivityLogService } from '../activity-log.service';
import { ClaimAdvanceService } from './claim-advance.service';
import { ClaimDiscardService } from './claim-discard.service';
import { ClaimFulfillmentService } from './claim-fulfillment.service';
import { ClaimStockService } from './claim-stock.service';
import { ClaimVendorReceiptService } from './claim-vendor-receipt.service';
import { ClaimVendorShipmentService } from './claim-vendor-shipment.service';
import { balancesOf } from './claim-qty.helper';

const CLAIM_NUMBER_PREFIX = 'CLM';

@Injectable()
export class ClaimService {
  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly claimStockService: ClaimStockService,
    private readonly claimVendorShipmentService: ClaimVendorShipmentService,
    private readonly claimVendorReceiptService: ClaimVendorReceiptService,
    private readonly claimDiscardService: ClaimDiscardService,
    private readonly claimFulfillmentService: ClaimFulfillmentService,
    private readonly claimAdvanceService: ClaimAdvanceService,
  ) {}

  private assertBusinessId(businessId?: string): string {
    if (!businessId) {
      throw new BadRequestException('Business context is required');
    }
    return businessId;
  }

  private async generateClaimNumber(
    source: DataSource | EntityManager,
  ): Promise<string> {
    const last = await source
      .getRepository(Claim)
      .createQueryBuilder('claim')
      .where('claim.claimNumber LIKE :prefix', {
        prefix: `${CLAIM_NUMBER_PREFIX}-%`,
      })
      .orderBy('claim.claimNumber', 'DESC')
      .getOne();

    let next = 1;
    if (last) {
      const suffix = last.claimNumber.replace(`${CLAIM_NUMBER_PREFIX}-`, '');
      next = (parseInt(suffix, 10) || 0) + 1;
    }
    return `${CLAIM_NUMBER_PREFIX}-${String(next).padStart(5, '0')}`;
  }

  private async assertWarehouse(
    manager: EntityManager,
    businessId: string,
    warehouseId: string,
  ) {
    const warehouse = await manager.getRepository(Warehouse).findOne({
      where: { id: warehouseId, businessId, deletedAt: IsNull() },
    });
    if (!warehouse) {
      throw new NotFoundException('Warehouse not found');
    }
    return warehouse;
  }

  private async assertCustomer(
    manager: EntityManager,
    businessId: string,
    partyId: string,
  ) {
    const party = await manager.getRepository(Party).findOne({
      where: { id: partyId, businessId, deletedAt: IsNull() },
    });
    if (!party) {
      throw new NotFoundException('Customer party not found');
    }
    if (party.type === PartyType.VENDOR) {
      throw new BadRequestException('Party must be a customer (or BOTH)');
    }
    return party;
  }

  private async assertVendor(
    manager: EntityManager,
    businessId: string,
    vendorId: string,
  ) {
    const vendor = await manager.getRepository(Party).findOne({
      where: { id: vendorId, businessId, deletedAt: IsNull() },
    });
    if (!vendor) {
      throw new NotFoundException('Vendor not found');
    }
    if (vendor.type === PartyType.CUSTOMER) {
      throw new BadRequestException('Party must be a vendor (or BOTH)');
    }
    return vendor;
  }

  private async assertSaleInvoiceForCustomer(
    manager: EntityManager,
    businessId: string,
    partyId: string,
    saleInvoiceId: string,
  ): Promise<SaleInvoice> {
    const invoice = await manager.getRepository(SaleInvoice).findOne({
      where: {
        id: saleInvoiceId,
        businessId,
        deletedAt: IsNull(),
      },
    });
    if (!invoice) {
      throw new NotFoundException('Sale invoice not found');
    }
    if (invoice.customerId !== partyId) {
      throw new BadRequestException(
        'Sale invoice does not belong to the selected customer',
      );
    }
    return invoice;
  }

  private async alreadyClaimedQtyForInvoiceItem(
    manager: EntityManager,
    saleInvoiceItemId: string,
    excludeClaimId?: string,
  ): Promise<number> {
    const params: unknown[] = [saleInvoiceItemId];
    let excludeSql = '';
    if (excludeClaimId) {
      params.push(excludeClaimId);
      excludeSql = `AND ci."claimId" <> $${params.length}::uuid`;
    }

    const rows = await manager.query(
      `
      SELECT COALESCE(SUM(ci."claimedQuantity"), 0)::int AS qty
      FROM claim_items ci
      INNER JOIN claims c ON c.id = ci."claimId"
      WHERE ci."saleInvoiceItemId" = $1::uuid
        AND c.status <> 'INVALID_DISCARDED'
        ${excludeSql}
      `,
      params,
    );
    return Number(rows?.[0]?.qty ?? 0);
  }

  /**
   * Resolves claim lines. When saleInvoiceId is set, lines may reference
   * saleInvoiceItemId (product lines only) and qty is capped by invoice remainder.
   */
  private async resolveClaimLines(
    manager: EntityManager,
    businessId: string,
    items: CreateClaimItemDto[],
    options: {
      saleInvoiceId: string | null;
      excludeClaimId?: string;
    },
  ): Promise<
    Array<{
      productId: string;
      productFlavourId: string | null;
      uomId: string;
      warehouseId: string;
      claimedQuantity: number;
      saleInvoiceItemId: string | null;
      notes: string | null;
      proofImage: string | null;
    }>
  > {
    const saleInvoiceId = options.saleInvoiceId;
    const hasAnyInvoiceLine = items.some((line) => Boolean(line.saleInvoiceItemId));

    if (hasAnyInvoiceLine && !saleInvoiceId) {
      throw new BadRequestException(
        'saleInvoiceId is required when claim items reference saleInvoiceItemId',
      );
    }

    const resolved: Array<{
      productId: string;
      productFlavourId: string | null;
      uomId: string;
      warehouseId: string;
      claimedQuantity: number;
      saleInvoiceItemId: string | null;
      notes: string | null;
      proofImage: string | null;
    }> = [];

    for (const line of items) {
      let productId = line.productId ?? '';
      let productFlavourId =
        line.productFlavourId != null ? String(line.productFlavourId) : null;
      let uomId = line.uomId ?? '';
      let warehouseId = line.warehouseId ?? '';
      let saleInvoiceItemId: string | null = line.saleInvoiceItemId ?? null;

      if (saleInvoiceItemId) {
        const invoiceItem = await manager
          .getRepository(SaleInvoiceItem)
          .findOne({
            where: {
              id: saleInvoiceItemId,
              deletedAt: IsNull(),
            },
          });
        if (!invoiceItem) {
          throw new NotFoundException(
            `Sale invoice item not found: ${saleInvoiceItemId}`,
          );
        }
        if (invoiceItem.saleInvoiceId !== saleInvoiceId) {
          throw new BadRequestException(
            'Sale invoice item does not belong to the selected invoice',
          );
        }
        if (!isProductSaleItem(invoiceItem) || !invoiceItem.productId) {
          throw new BadRequestException(
            'Only product lines on the sale invoice can be claimed',
          );
        }
        if (!invoiceItem.uomId) {
          throw new BadRequestException(
            `Sale invoice item ${saleInvoiceItemId} has no UOM`,
          );
        }

        productId = invoiceItem.productId;
        uomId = invoiceItem.uomId;
        productFlavourId = invoiceItem.productFlavourId
          ? String(invoiceItem.productFlavourId)
          : null;
        if (invoiceItem.warehouseId) {
          warehouseId = invoiceItem.warehouseId;
        } else if (!line.warehouseId) {
          throw new BadRequestException(
            `warehouseId is required for invoice item ${saleInvoiceItemId}`,
          );
        } else {
          warehouseId = line.warehouseId;
        }

        if (line.productId && line.productId !== productId) {
          throw new BadRequestException(
            'productId does not match the selected sale invoice item',
          );
        }
        if (line.uomId && line.uomId !== uomId) {
          throw new BadRequestException(
            'uomId does not match the selected sale invoice item',
          );
        }

        const alreadyClaimed = await this.alreadyClaimedQtyForInvoiceItem(
          manager,
          saleInvoiceItemId,
          options.excludeClaimId,
        );
        const remaining =
          Number(invoiceItem.quantity) - alreadyClaimed;
        if (line.claimedQuantity > remaining) {
          throw new BadRequestException(
            `Claimed quantity ${line.claimedQuantity} exceeds remaining invoice qty ${Math.max(0, remaining)} for item ${saleInvoiceItemId}`,
          );
        }
      } else if (!productId || !uomId || !warehouseId) {
        throw new BadRequestException(
          'productId, uomId and warehouseId are required when saleInvoiceItemId is not set',
        );
      }

      const product = await manager.getRepository(Product).findOne({
        where: {
          id: productId,
          businessId,
          isDelete: false,
        },
      });
      if (!product) {
        throw new NotFoundException(`Product not found: ${productId}`);
      }

      const uom = await manager.getRepository(Uom).findOne({
        where: { id: uomId, businessId },
      });
      if (!uom) {
        throw new NotFoundException(`UOM not found: ${uomId}`);
      }

      await this.assertWarehouse(manager, businessId, warehouseId);

      if (productFlavourId != null) {
        const flavour = await manager.getRepository(ProductFlavour).findOne({
          where: {
            id: productFlavourId,
            productId,
          },
        });
        if (!flavour) {
          throw new NotFoundException(
            `Product flavour not found: ${productFlavourId}`,
          );
        }
      }

      resolved.push({
        productId,
        productFlavourId,
        uomId,
        warehouseId,
        claimedQuantity: line.claimedQuantity,
        saleInvoiceItemId,
        notes: line.notes?.trim() || null,
        proofImage: line.proofImage?.trim() || null,
      });
    }

    return resolved;
  }

  private mapClaim(claim: Claim) {
    return {
      ...claim,
      saleInvoice: claim.saleInvoice
        ? {
            id: claim.saleInvoice.id,
            invoiceNumber: claim.saleInvoice.invoiceNumber,
            invoiceDate: claim.saleInvoice.invoiceDate,
          }
        : null,
    };
  }

  /**
   * Column-level update via SQL — avoids save() relation sync and RelationId
   * read-only fields on the cleaned Claim entity.
   */
  private async patchClaim(
    manager: EntityManager,
    claimId: string,
    patch: Partial<{
      status: ClaimStatus;
      vendorId: string | null;
      isValid: boolean | null;
      invalidReason: string | null;
      notes: string | null;
      partyId: string | null;
      warehouseId: string | null;
      saleInvoiceId: string | null;
      claimDate: Date;
      closedAt: Date | null;
    }>,
  ) {
    const sets: string[] = [];
    const params: unknown[] = [];
    const add = (column: string, value: unknown) => {
      params.push(value);
      sets.push(`"${column}" = $${params.length}`);
    };

    if (patch.status !== undefined) add('status', patch.status);
    if (patch.vendorId !== undefined) add('vendorId', patch.vendorId);
    if (patch.isValid !== undefined) add('isValid', patch.isValid);
    if (patch.invalidReason !== undefined) {
      add('invalidReason', patch.invalidReason);
    }
    if (patch.notes !== undefined) add('notes', patch.notes);
    if (patch.partyId !== undefined) add('partyId', patch.partyId);
    if (patch.warehouseId !== undefined) add('warehouseId', patch.warehouseId);
    if (patch.saleInvoiceId !== undefined) {
      add('saleInvoiceId', patch.saleInvoiceId);
    }
    if (patch.claimDate !== undefined) add('claimDate', patch.claimDate);
    if (patch.closedAt !== undefined) add('closedAt', patch.closedAt);

    if (!sets.length) {
      return;
    }

    params.push(claimId);
    await manager.query(
      `UPDATE claims SET ${sets.join(', ')}, "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = $${params.length}::uuid`,
      params,
    );
  }

  private async loadClaimOrFail(
    manager: EntityManager | DataSource,
    businessId: string,
    id: string,
  ): Promise<Claim> {
    const claim = await manager
      .getRepository(Claim)
      .createQueryBuilder('claim')
      .leftJoinAndSelect('claim.party', 'party')
      .leftJoinAndSelect('claim.warehouse', 'warehouse')
      .leftJoinAndSelect('claim.vendor', 'vendor')
      .leftJoinAndSelect('claim.saleInvoice', 'saleInvoice')
      .leftJoinAndSelect('claim.createdByUser', 'createdByUser')
      .leftJoinAndSelect('claim.items', 'items')
      .leftJoinAndSelect('items.product', 'itemProduct')
      .leftJoinAndSelect('items.productFlavour', 'itemProductFlavour')
      .leftJoinAndSelect('itemProductFlavour.flavour', 'itemFlavour')
      .leftJoinAndSelect('items.uom', 'itemUom')
      .leftJoinAndSelect('items.warehouse', 'itemWarehouse')
      .leftJoinAndSelect('items.saleInvoiceItem', 'itemSaleInvoiceItem')
      .leftJoinAndSelect('items.batches', 'itemBatches')
      .leftJoinAndSelect('claim.batches', 'batches')
      .where('claim.id = :id', { id })
      .andWhere('claim.businessId = :businessId', { businessId })
      .getOne();
    if (!claim) {
      throw new NotFoundException('Claim not found');
    }
    return claim;
  }

  async create(
    tenantDb: DataSource,
    businessId: string | undefined,
    dto: CreateClaimDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);

    if (dto.sourceType === ClaimSourceType.CUSTOMER && !dto.partyId) {
      throw new BadRequestException('partyId is required for CUSTOMER claims');
    }
    if (dto.sourceType === ClaimSourceType.OWN_LOCATION && !dto.warehouseId) {
      throw new BadRequestException(
        'warehouseId is required for OWN_LOCATION claims',
      );
    }
    if (
      dto.saleInvoiceId &&
      dto.sourceType !== ClaimSourceType.CUSTOMER
    ) {
      throw new BadRequestException(
        'saleInvoiceId is only allowed for CUSTOMER claims',
      );
    }

    const created = await tenantDb.transaction(async (manager) => {
      let saleInvoiceId: string | null = null;

      if (dto.sourceType === ClaimSourceType.CUSTOMER) {
        await this.assertCustomer(manager, scopedBusinessId, dto.partyId!);
        if (dto.saleInvoiceId) {
          await this.assertSaleInvoiceForCustomer(
            manager,
            scopedBusinessId,
            dto.partyId!,
            dto.saleInvoiceId,
          );
          saleInvoiceId = dto.saleInvoiceId;
        }
      } else {
        await this.assertWarehouse(manager, scopedBusinessId, dto.warehouseId!);
      }

      const lines = await this.resolveClaimLines(
        manager,
        scopedBusinessId,
        dto.items,
        { saleInvoiceId },
      );

      const claimNumber =
        dto.claimNumber?.trim() || (await this.generateClaimNumber(manager));
      const existing = await manager.getRepository(Claim).findOne({
        where: { claimNumber },
      });
      if (existing) {
        throw new ConflictException(
          `Claim number ${claimNumber} already exists`,
        );
      }

      const claimId = (
        await manager.query(
          `
          INSERT INTO claims (
            "businessId", "claimNumber", "claimDate", "sourceType",
            "partyId", "warehouseId", "vendorId", "saleInvoiceId", "status",
            "isValid", "invalidReason", "notes", "createdBy", "closedAt"
          ) VALUES (
            $1::uuid, $2, $3::date, $4::claims_sourcetype_enum,
            $5::uuid, $6::uuid, NULL, $7::uuid, $8::claims_status_enum,
            NULL, NULL, $9, $10::uuid, NULL
          )
          RETURNING "id"
          `,
          [
            scopedBusinessId,
            claimNumber,
            dto.claimDate,
            dto.sourceType,
            dto.sourceType === ClaimSourceType.CUSTOMER ? dto.partyId! : null,
            dto.sourceType === ClaimSourceType.OWN_LOCATION
              ? dto.warehouseId!
              : null,
            saleInvoiceId,
            ClaimStatus.DRAFT,
            dto.notes?.trim() || null,
            actorUserId,
          ],
        )
      )[0].id as string;

      for (const line of lines) {
        await manager.query(
          `
          INSERT INTO claim_items (
            "claimId", "productId", "productFlavourId", "uomId", "warehouseId",
            "saleInvoiceItemId",
            "claimedQuantity", "qtyDiscarded", "qtySent", "qtyReceived",
            "qtyRejected", "qtyGiven", "unitOutcome", "discardType", "discardReason",
            "notes", "proofImage"
          ) VALUES (
            $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
            $6::uuid,
            $7::int, 0, 0, 0, 0, 0, $8::claim_items_unitoutcome_enum, NULL, NULL,
            $9, $10
          )
          `,
          [
            claimId,
            line.productId,
            line.productFlavourId,
            line.uomId,
            line.warehouseId,
            line.saleInvoiceItemId,
            line.claimedQuantity,
            ClaimItemUnitOutcome.PENDING,
            line.notes,
            line.proofImage,
          ],
        );
      }

      return this.loadClaimOrFail(manager, scopedBusinessId, claimId);
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'CLAIM_CREATED',
      description: `Claim ${created.claimNumber} created`,
      metadata: { claimId: created.id, claimNumber: created.claimNumber },
    });

    return { data: this.mapClaim(created) };
  }

  async list(
    tenantDb: DataSource,
    businessId: string | undefined,
    query: {
      page?: number;
      limit?: number;
      search?: string;
      status?: ClaimStatus;
      sourceType?: ClaimSourceType;
      advanceFlag?: ClaimAdvanceFlag;
    },
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));

    const qb = tenantDb
      .getRepository(Claim)
      .createQueryBuilder('claim')
      .leftJoinAndSelect('claim.party', 'party')
      .leftJoinAndSelect('claim.warehouse', 'warehouse')
      .leftJoinAndSelect('claim.vendor', 'vendor')
      .leftJoinAndSelect('claim.saleInvoice', 'saleInvoice')
      .where('claim.businessId = :businessId', { businessId: scopedBusinessId })
      .orderBy('claim.claimDate', 'DESC')
      .addOrderBy('claim.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (query.status) {
      qb.andWhere('claim.status = :status', { status: query.status });
    }
    if (query.sourceType) {
      qb.andWhere('claim.sourceType = :sourceType', {
        sourceType: query.sourceType,
      });
    }
    if (query.advanceFlag) {
      if (!Object.values(ClaimAdvanceFlag).includes(query.advanceFlag)) {
        throw new BadRequestException('Invalid advanceFlag');
      }
      qb.andWhere('claim.advanceFlag = :advanceFlag', {
        advanceFlag: query.advanceFlag,
      });
    }
    if (query.search?.trim()) {
      const search = `%${query.search.trim()}%`;
      qb.andWhere(
        '(claim.claimNumber ILIKE :search OR saleInvoice.invoiceNumber ILIKE :search)',
        { search },
      );
    }

    const [rows, total] = await qb.getManyAndCount();

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'CLAIM_LISTED',
      description: 'Claims listed',
      metadata: { count: rows.length },
    });

    return {
      data: rows.map((row) => this.mapClaim(row)),
      meta: { total, page, limit },
    };
  }

  async view(
    tenantDb: DataSource,
    businessId: string | undefined,
    id: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const claim = await this.loadClaimOrFail(
      tenantDb,
      scopedBusinessId,
      id,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'CLAIM_VIEWED',
      description: `Claim ${claim.claimNumber} viewed`,
      metadata: { claimId: claim.id },
    });

    return { data: this.mapClaim(claim) };
  }

  async update(
    tenantDb: DataSource,
    businessId: string | undefined,
    id: string,
    dto: UpdateClaimDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);

    const updated = await tenantDb.transaction(async (manager) => {
      const claim = await this.loadClaimOrFail(manager, scopedBusinessId, id);
      if (claim.status !== ClaimStatus.DRAFT) {
        throw new BadRequestException('Only DRAFT claims can be updated');
      }

      const patch: Parameters<ClaimService['patchClaim']>[2] = {};
      if (dto.claimDate) {
        patch.claimDate = new Date(dto.claimDate);
      }
      if (dto.notes !== undefined) {
        patch.notes = dto.notes?.trim() || null;
      }

      let partyId = claim.partyId;
      let saleInvoiceId = claim.saleInvoiceId;

      if (claim.sourceType === ClaimSourceType.CUSTOMER && dto.partyId) {
        await this.assertCustomer(manager, scopedBusinessId, dto.partyId);
        patch.partyId = dto.partyId;
        partyId = dto.partyId;
      }
      if (
        claim.sourceType === ClaimSourceType.OWN_LOCATION &&
        dto.warehouseId
      ) {
        await this.assertWarehouse(manager, scopedBusinessId, dto.warehouseId);
        patch.warehouseId = dto.warehouseId;
      }

      if (dto.saleInvoiceId !== undefined) {
        if (claim.sourceType !== ClaimSourceType.CUSTOMER) {
          throw new BadRequestException(
            'saleInvoiceId is only allowed for CUSTOMER claims',
          );
        }
        if (dto.saleInvoiceId === null) {
          patch.saleInvoiceId = null;
          saleInvoiceId = null;
        } else {
          const customerId = partyId ?? claim.partyId;
          if (!customerId) {
            throw new BadRequestException(
              'partyId is required before linking a sale invoice',
            );
          }
          await this.assertSaleInvoiceForCustomer(
            manager,
            scopedBusinessId,
            customerId,
            dto.saleInvoiceId,
          );
          patch.saleInvoiceId = dto.saleInvoiceId;
          saleInvoiceId = dto.saleInvoiceId;
        }
      }

      if (Object.keys(patch).length) {
        await this.patchClaim(manager, claim.id, patch);
      }

      if (dto.items?.length) {
        const lines = await this.resolveClaimLines(
          manager,
          scopedBusinessId,
          dto.items,
          {
            saleInvoiceId: saleInvoiceId ?? null,
            excludeClaimId: claim.id,
          },
        );
        await manager.query(
          `DELETE FROM claim_items WHERE "claimId" = $1::uuid`,
          [claim.id],
        );
        for (const line of lines) {
          await manager.query(
            `
            INSERT INTO claim_items (
              "claimId", "productId", "productFlavourId", "uomId", "warehouseId",
              "saleInvoiceItemId",
              "claimedQuantity", "qtyDiscarded", "qtySent", "qtyReceived",
              "qtyRejected", "qtyGiven", "unitOutcome", "discardType", "discardReason",
              "notes", "proofImage"
            ) VALUES (
              $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid,
              $6::uuid,
              $7::int, 0, 0, 0, 0, 0, $8::claim_items_unitoutcome_enum, NULL, NULL,
              $9, $10
            )
            `,
            [
              claim.id,
              line.productId,
              line.productFlavourId,
              line.uomId,
              line.warehouseId,
              line.saleInvoiceItemId,
              line.claimedQuantity,
              ClaimItemUnitOutcome.PENDING,
              line.notes,
              line.proofImage,
            ],
          );
        }
      }

      return this.loadClaimOrFail(manager, scopedBusinessId, claim.id);
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'CLAIM_UPDATED',
      description: `Claim ${updated.claimNumber} updated`,
      metadata: { claimId: updated.id },
    });

    return { data: this.mapClaim(updated) };
  }

  async delete(
    tenantDb: DataSource,
    businessId: string | undefined,
    id: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);

    await tenantDb.transaction(async (manager) => {
      const claim = await this.loadClaimOrFail(manager, scopedBusinessId, id);
      if (claim.status !== ClaimStatus.DRAFT) {
        throw new BadRequestException('Only DRAFT claims can be deleted');
      }
      await manager.query(
        `DELETE FROM claim_items WHERE "claimId" = $1::uuid`,
        [claim.id],
      );
      await manager.query(`DELETE FROM claims WHERE "id" = $1::uuid`, [
        claim.id,
      ]);
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'CLAIM_DELETED',
      description: `Claim ${id} deleted`,
      metadata: { claimId: id },
    });

    return { message: 'Claim deleted' };
  }

  /** DRAFT → SUBMITTED: create claim batches + increase claim stock */
  async submit(
    tenantDb: DataSource,
    businessId: string | undefined,
    id: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);

    const updated = await tenantDb.transaction(async (manager) => {
      const claim = await this.loadClaimOrFail(manager, scopedBusinessId, id);
      if (claim.status !== ClaimStatus.DRAFT) {
        throw new BadRequestException('Only DRAFT claims can be submitted');
      }
      if (!claim.items?.length) {
        throw new BadRequestException('Claim must have items');
      }

      await this.claimStockService.intakeFromClaim(
        manager,
        claim,
        claim.items,
        scopedBusinessId,
      );
      await this.patchClaim(manager, claim.id, {
        status: ClaimStatus.SUBMITTED,
      });
      return this.loadClaimOrFail(manager, scopedBusinessId, claim.id);
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'CLAIM_SUBMITTED',
      description: `Claim ${updated.claimNumber} submitted (claim stock intake)`,
      metadata: { claimId: updated.id },
    });

    return { data: this.mapClaim(updated) };
  }

  async validate(
    tenantDb: DataSource,
    businessId: string | undefined,
    id: string,
    dto: ValidateClaimDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);

    const updated = await tenantDb.transaction(async (manager) => {
      const claim = await this.loadClaimOrFail(manager, scopedBusinessId, id);
      if (
        claim.status !== ClaimStatus.SUBMITTED &&
        claim.status !== ClaimStatus.DRAFT
      ) {
        throw new BadRequestException(
          'Only DRAFT or SUBMITTED claims can be validated',
        );
      }

      if (claim.status === ClaimStatus.DRAFT) {
        await this.claimStockService.intakeFromClaim(
          manager,
          claim,
          claim.items ?? [],
          scopedBusinessId,
        );
      }

      if (!dto.isValid) {
        await this.consumeAllItems(
          manager,
          scopedBusinessId,
          claim,
          ClaimItemUnitOutcome.DISCARDED,
          ClaimDiscardType.AS_IS,
          dto.discardReason || dto.invalidReason || 'Invalid claim',
        );
        await this.patchClaim(manager, claim.id, {
          isValid: false,
          invalidReason: dto.invalidReason?.trim() || 'Invalid claim',
          status: ClaimStatus.CLOSED,
          closedAt: new Date(),
        });
      } else {
        await this.patchClaim(manager, claim.id, {
          isValid: true,
          invalidReason: null,
          status: ClaimStatus.VALIDATED,
        });
      }

      return this.loadClaimOrFail(manager, scopedBusinessId, claim.id);
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'CLAIM_VALIDATED',
      description: `Claim ${updated.claimNumber} validated (isValid=${dto.isValid})`,
      metadata: { claimId: updated.id, isValid: dto.isValid },
    });

    return { data: this.mapClaim(updated) };
  }

  async sendToVendor(
    tenantDb: DataSource,
    businessId: string | undefined,
    id: string,
    dto: SendToVendorDto,
    actorUserId: string,
  ) {
    return this.claimVendorShipmentService.createAndShip(
      tenantDb,
      businessId,
      {
        claimId: id,
        vendorId: dto.vendorId,
        shipmentDate: dto.shipmentDate,
        notes: dto.notes,
        proofImage: dto.proofImage,
        items: dto.items,
      },
      actorUserId,
    );
  }

  async receiveFromVendor(
    tenantDb: DataSource,
    businessId: string | undefined,
    id: string,
    dto: ReceiveFromVendorDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const claim = await this.loadClaimOrFail(
      tenantDb.manager,
      scopedBusinessId,
      id,
    );
    if (!claim.vendorId) {
      throw new BadRequestException('Claim has no vendor — send to vendor first');
    }
    const warehouseId =
      claim.items?.[0]?.warehouseId ?? claim.warehouseId ?? null;
    if (!warehouseId) {
      throw new BadRequestException('Receive warehouse is required');
    }

    const itemById = new Map((claim.items ?? []).map((row) => [row.id, row]));
    return this.claimVendorReceiptService.createAndPost(
      tenantDb,
      businessId,
      {
        claimId: id,
        vendorId: claim.vendorId,
        warehouseId,
        items: dto.items.map((line) => {
          const item = itemById.get(line.claimItemId);
          if (!item) {
            throw new BadRequestException(
              `Claim item ${line.claimItemId} not on this claim`,
            );
          }
          const accepted =
            line.decision === ClaimVendorItemDecision.ACCEPTED
              ? line.quantity
              : 0;
          const rejected =
            line.decision === ClaimVendorItemDecision.REJECTED
              ? line.quantity
              : 0;
          return {
            claimItemId: line.claimItemId,
            shipmentItemId: line.shipmentItemId,
            acceptedQuantity: accepted,
            rejectedQuantity: rejected,
            rejectReason: line.rejectReason,
            rejectedAction:
              rejected > 0 ? ClaimDiscardType.AS_IS : undefined,
          };
        }),
      },
      actorUserId,
    );
  }

  async discard(
    tenantDb: DataSource,
    businessId: string | undefined,
    id: string,
    dto: DiscardClaimDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const claim = await this.loadClaimOrFail(
      tenantDb.manager,
      scopedBusinessId,
      id,
    );

    const lines = (claim.items ?? [])
      .map((item) => {
        const { toSend } = balancesOf(item);
        return toSend > 0
          ? {
              claimItemId: item.id,
              quantity: toSend,
              reason: dto.reason,
              action: dto.discardType,
              notes: dto.notes,
            }
          : null;
      })
      .filter(Boolean) as Array<{
      claimItemId: string;
      quantity: number;
      reason: string;
      action: ClaimDiscardType;
      notes?: string | null;
    }>;

    if (!lines.length) {
      throw new BadRequestException('No remaining To-send qty to discard');
    }

    return this.claimDiscardService.createAndPost(
      tenantDb,
      businessId,
      {
        claimId: id,
        notes: dto.notes,
        items: lines,
      },
      actorUserId,
    );
  }

  /**
   * After the claim is at the vendor, give the customer sellable warehouse
   * stock instead of waiting. Vendor receipt later restocks that warehouse.
   */
  async checkIssueFromStock(
    tenantDb: DataSource,
    businessId: string | undefined,
    id: string,
  ) {
    const data = await this.claimAdvanceService.checkAvailability(
      tenantDb,
      businessId,
      id,
    );
    return { data };
  }

  async issueFromWarehouseStock(
    tenantDb: DataSource,
    businessId: string | undefined,
    id: string,
    notes: string | null | undefined,
    actorUserId: string,
  ) {
    await this.claimAdvanceService.issueFromWarehouseStock(
      tenantDb,
      businessId,
      id,
      actorUserId,
      notes,
    );
    const claim = await this.loadClaimOrFail(
      tenantDb,
      this.assertBusinessId(businessId),
      id,
    );
    return { data: this.mapClaim(claim) };
  }

  /** Vendor accepted → deliver to customer (CUSTOMER source) */
  async deliverToCustomer(
    tenantDb: DataSource,
    businessId: string | undefined,
    id: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const claim = await this.loadClaimOrFail(
      tenantDb.manager,
      scopedBusinessId,
      id,
    );
    if (claim.advanceFlag !== ClaimAdvanceFlag.NONE) {
      throw new BadRequestException(
        'Customer was already issued from warehouse stock. Vendor receipt restocks inventory instead of a second delivery.',
      );
    }
    const items = (claim.items ?? [])
      .map((item) => {
        const { readyToGive } = balancesOf(item);
        return readyToGive > 0
          ? { claimItemId: item.id, quantity: readyToGive }
          : null;
      })
      .filter(Boolean) as Array<{ claimItemId: string; quantity: number }>;

    if (!items.length) {
      throw new BadRequestException('No Ready-to-give qty to deliver');
    }

    return this.claimFulfillmentService.createAndPost(
      tenantDb,
      businessId,
      {
        claimId: id,
        type: ClaimFulfillmentType.DELIVER_TO_CUSTOMER,
        partyId: claim.partyId,
        items,
      },
      actorUserId,
    );
  }

  /** Vendor accepted → return to own warehouse/showroom */
  async returnToLocation(
    tenantDb: DataSource,
    businessId: string | undefined,
    id: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const claim = await this.loadClaimOrFail(
      tenantDb.manager,
      scopedBusinessId,
      id,
    );
    const items = (claim.items ?? [])
      .map((item) => {
        const { readyToGive } = balancesOf(item);
        return readyToGive > 0
          ? { claimItemId: item.id, quantity: readyToGive }
          : null;
      })
      .filter(Boolean) as Array<{ claimItemId: string; quantity: number }>;

    if (!items.length) {
      throw new BadRequestException('No Ready-to-give qty to return');
    }

    return this.claimFulfillmentService.createAndPost(
      tenantDb,
      businessId,
      {
        claimId: id,
        type: ClaimFulfillmentType.RETURN_TO_LOCATION,
        warehouseId: claim.warehouseId,
        items,
      },
      actorUserId,
    );
  }

  private async consumeAllItems(
    manager: EntityManager,
    businessId: string,
    claim: Claim,
    outcome: ClaimItemUnitOutcome,
    discardType: ClaimDiscardType,
    reason: string,
  ) {
    const items = claim.items ?? [];
    await this.claimStockService.consumeClaimItems(
      manager,
      businessId,
      items.map((item) => ({
        item,
        quantity: Number(item.claimedQuantity),
      })),
    );
    for (const item of items) {
      await manager.getRepository(ClaimItem).update(
        { id: item.id },
        {
          unitOutcome: outcome,
          discardType,
          discardReason: reason,
        },
      );
    }
  }
}
