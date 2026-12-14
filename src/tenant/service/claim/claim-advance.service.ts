import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  Claim,
  ClaimAdvanceFlag,
  ClaimSourceType,
  ClaimStatus,
} from 'src/tenant-db/entities/claim/claim.entity';
import { ReferenceType, StockBalance } from 'src/tenant-db/entities/stock.entity';
import { ActivityLogService } from '../activity-log.service';
import { StockService } from '../stock.service';
import {
  assertBusinessId,
  balancesOf,
  refreshClaimStatusFromBalances,
  roundQty,
} from './claim-qty.helper';

type IssueLine = {
  claimItemId: string;
  warehouseId: string;
  productId: string;
  uomId: string;
  productName: string;
  quantity: number;
};

@Injectable()
export class ClaimAdvanceService {
  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly stockService: StockService,
  ) {}

  /**
   * Hand the customer sellable warehouse stock now.
   * The defective unit stays at the vendor; its later receipt restocks inventory.
   */
  async issueFromWarehouseStock(
    tenantDb: DataSource,
    businessId: string | undefined,
    claimId: string,
    actorUserId: string,
    notes?: string | null,
  ) {
    const scoped = assertBusinessId(businessId);

    const issued = await tenantDb.transaction(async (manager) => {
      await manager.query(
        `
        SELECT "id" FROM claims
        WHERE "id" = $1::uuid AND "businessId" = $2::uuid
        FOR UPDATE
        `,
        [claimId, scoped],
      );
      const claim = await this.loadClaim(manager, scoped, claimId);
      this.assertCanIssue(claim);

      const lines = this.linesToIssue(claim);
      await this.assertStockCovers(manager, scoped, lines);

      const byWarehouse = new Map<string, IssueLine[]>();
      for (const line of lines) {
        const group = byWarehouse.get(line.warehouseId) ?? [];
        group.push(line);
        byWarehouse.set(line.warehouseId, group);
      }

      for (const [warehouseId, group] of byWarehouse) {
        await this.stockService.consumeStockOut(manager, {
          businessId: scoped,
          warehouseId,
          referenceType: ReferenceType.CLAIM_ADVANCE,
          lines: group.map((line) => ({
            productId: line.productId,
            uomId: line.uomId,
            quantity: line.quantity,
          })),
        });
      }

      for (const line of lines) {
        await manager.query(
          `
          UPDATE claim_items
          SET "qtyIssuedFromStock" = "qtyIssuedFromStock" + $1::int,
              "updatedAt" = CURRENT_TIMESTAMP
          WHERE "id" = $2::uuid
          `,
          [line.quantity, line.claimItemId],
        );
      }

      await manager.query(
        `
        UPDATE claims
        SET "advanceFlag" = $1::claims_advanceflag_enum,
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = $2::uuid
        `,
        [ClaimAdvanceFlag.ISSUED_FROM_STOCK, claim.id],
      );

      await refreshClaimStatusFromBalances(manager, claim.id);
      return {
        claimNumber: claim.claimNumber,
        lines: lines.map((line) => ({
          claimItemId: line.claimItemId,
          quantity: line.quantity,
        })),
      };
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scoped,
      action: 'CLAIM_ISSUED_FROM_STOCK',
      description: `Claim ${issued.claimNumber} issued to customer from warehouse stock`,
      metadata: {
        claimId,
        notes: notes?.trim() || null,
        lines: issued.lines,
      },
    });

    return issued;
  }

  private assertCanIssue(claim: Claim) {
    if (claim.sourceType !== ClaimSourceType.CUSTOMER) {
      throw new BadRequestException(
        'Issue from warehouse stock is only for customer claims',
      );
    }
    if (claim.advanceFlag !== ClaimAdvanceFlag.NONE) {
      throw new BadRequestException(
        'This claim was already issued from warehouse stock',
      );
    }
    if (claim.status !== ClaimStatus.SENT_TO_VENDOR) {
      throw new BadRequestException(
        'Issue from warehouse stock only after the claim is sent to the vendor',
      );
    }
  }

  private linesToIssue(claim: Claim): IssueLine[] {
    const lines: IssueLine[] = [];

    for (const item of claim.items ?? []) {
      const balances = balancesOf(item);
      if (balances.toSend > 0) {
        throw new BadRequestException(
          'Send the full claim to the vendor before issuing from warehouse stock',
        );
      }
      if (
        roundQty(item.qtyReceived) > 0 ||
        roundQty(item.qtyRejected) > 0 ||
        roundQty(item.qtyGiven) > 0 ||
        roundQty(item.qtyIssuedFromStock) > 0
      ) {
        throw new BadRequestException(
          'Warehouse stock issue is only available before any vendor receipt or delivery',
        );
      }
      if (balances.atVendor <= 0) {
        continue;
      }
      lines.push({
        claimItemId: item.id,
        warehouseId: item.warehouseId,
        productId: item.productId,
        uomId: item.uomId,
        productName: item.product?.name ?? item.productId,
        quantity: balances.atVendor,
      });
    }

    if (!lines.length) {
      throw new BadRequestException(
        'Nothing is at the vendor to replace from warehouse stock',
      );
    }

    return lines;
  }

  private async assertStockCovers(
    manager: EntityManager,
    businessId: string,
    lines: IssueLine[],
  ) {
    const groups = new Map<
      string,
      { warehouseId: string; productId: string; uomId: string; productName: string; quantity: number }
    >();

    for (const line of lines) {
      const key = `${line.warehouseId}|${line.productId}|${line.uomId}`;
      const existing = groups.get(key);
      if (existing) {
        existing.quantity += line.quantity;
      } else {
        groups.set(key, {
          warehouseId: line.warehouseId,
          productId: line.productId,
          uomId: line.uomId,
          productName: line.productName,
          quantity: line.quantity,
        });
      }
    }

    const shortages: string[] = [];
    for (const group of groups.values()) {
      const available = await this.availableQty(manager, businessId, group);
      if (available < group.quantity) {
        shortages.push(
          `${group.productName}: available ${available}, needed ${group.quantity}`,
        );
      }
    }

    if (shortages.length) {
      throw new BadRequestException(
        `Warehouse stock does not cover this claim. ${shortages.join('; ')}`,
      );
    }
  }

  private async availableQty(
    manager: EntityManager,
    businessId: string,
    group: { warehouseId: string; productId: string; uomId: string },
  ): Promise<number> {
    const row = await manager
      .getRepository(StockBalance)
      .createQueryBuilder('balance')
      .select('COALESCE(SUM(balance.quantityAvailable), 0)', 'total')
      .where('balance.businessId = :businessId', { businessId })
      .andWhere('balance.warehouseId = :warehouseId', {
        warehouseId: group.warehouseId,
      })
      .andWhere('balance.productId = :productId', { productId: group.productId })
      .andWhere('balance.uomId = :uomId', { uomId: group.uomId })
      .andWhere('balance.deletedAt IS NULL')
      .getRawOne<{ total: string }>();
    return Number(row?.total ?? 0);
  }

  private async loadClaim(
    manager: EntityManager,
    businessId: string,
    claimId: string,
  ) {
    const claim = await manager
      .getRepository(Claim)
      .createQueryBuilder('claim')
      .leftJoinAndSelect('claim.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .where('claim.id = :claimId', { claimId })
      .andWhere('claim.businessId = :businessId', { businessId })
      .getOne();
    if (!claim) {
      throw new NotFoundException('Claim not found');
    }
    return claim;
  }
}
