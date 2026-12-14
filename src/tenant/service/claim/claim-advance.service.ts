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
  warehouseName: string;
  productId: string;
  productName: string;
  productFlavourId: string | null;
  flavourName: string | null;
  uomId: string;
  uomName: string;
  quantity: number;
};

export type IssueStockAvailabilityLine = {
  claimItemId: string;
  warehouseId: string;
  warehouseName: string;
  productId: string;
  productName: string;
  productFlavourId: string | null;
  flavourName: string | null;
  uomId: string;
  uomName: string;
  needed: number;
  available: number;
  covered: boolean;
};

@Injectable()
export class ClaimAdvanceService {
  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly stockService: StockService,
  ) {}

  /**
   * Read-only check for the issue-from-stock button.
   * Does not move stock. `canIssue` is true only when the claim is eligible
   * and every line's warehouse has enough available qty.
   */
  async checkAvailability(
    tenantDb: DataSource,
    businessId: string | undefined,
    claimId: string,
  ) {
    const scoped = assertBusinessId(businessId);
    const claim = await this.loadClaim(tenantDb.manager, scoped, claimId);
    const blocked = this.eligibilityReason(claim);
    if (blocked) {
      return {
        claimId: claim.id,
        claimNumber: claim.claimNumber,
        canIssue: false,
        reason: blocked,
        lines: [] as IssueStockAvailabilityLine[],
      };
    }

    let lines: IssueLine[];
    try {
      lines = this.linesToIssue(claim);
    } catch (error) {
      if (error instanceof BadRequestException) {
        return {
          claimId: claim.id,
          claimNumber: claim.claimNumber,
          canIssue: false,
          reason: this.exceptionMessage(error),
          lines: [] as IssueStockAvailabilityLine[],
        };
      }
      throw error;
    }

    const coverage = await this.stockCoverage(tenantDb.manager, scoped, lines);
    const canIssue = coverage.every((line) => line.covered);
    return {
      claimId: claim.id,
      claimNumber: claim.claimNumber,
      canIssue,
      reason: canIssue ? null : 'Warehouse stock does not cover this claim',
      lines: coverage,
    };
  }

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
      const coverage = await this.stockCoverage(manager, scoped, lines);
      const shortages = new Map<
        string,
        { productName: string; available: number; needed: number }
      >();
      for (const line of coverage) {
        if (line.covered) continue;
        const key = `${line.warehouseId}|${line.productId}|${line.uomId}`;
        const current = shortages.get(key);
        if (current) {
          current.needed += line.needed;
        } else {
          shortages.set(key, {
            productName: line.productName,
            available: line.available,
            needed: line.needed,
          });
        }
      }
      if (shortages.size) {
        throw new BadRequestException(
          `Warehouse stock does not cover this claim. ${[...shortages.values()]
            .map(
              (line) =>
                `${line.productName}: available ${line.available}, needed ${line.needed}`,
            )
            .join('; ')}`,
        );
      }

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
    const reason = this.eligibilityReason(claim);
    if (reason) {
      throw new BadRequestException(reason);
    }
  }

  private eligibilityReason(claim: Claim): string | null {
    if (claim.sourceType !== ClaimSourceType.CUSTOMER) {
      return 'Issue from warehouse stock is only for customer claims';
    }
    if (claim.advanceFlag !== ClaimAdvanceFlag.NONE) {
      return 'This claim was already issued from warehouse stock';
    }
    if (claim.status !== ClaimStatus.SENT_TO_VENDOR) {
      return 'Issue from warehouse stock only after the claim is sent to the vendor';
    }
    return null;
  }

  private exceptionMessage(error: BadRequestException): string {
    const response = error.getResponse();
    if (typeof response === 'string') {
      return response;
    }
    const message = (response as { message?: string | string[] }).message;
    if (Array.isArray(message)) {
      return message.join(', ');
    }
    return message || error.message;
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
        warehouseName: item.warehouse?.name ?? item.warehouseId,
        productId: item.productId,
        productName: item.product?.name ?? item.productId,
        productFlavourId: item.productFlavourId,
        flavourName: item.productFlavour?.flavour?.name ?? null,
        uomId: item.uomId,
        uomName: item.uom?.name ?? item.uomId,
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

  private stockKey(line: IssueLine): string {
    return `${line.warehouseId}|${line.productId}|${line.uomId}`;
  }

  /**
   * Lines that share a warehouse + product + UOM share one available qty.
   * `covered` is false for every line in that group when the sum exceeds stock.
   */
  private async stockCoverage(
    manager: EntityManager,
    businessId: string,
    lines: IssueLine[],
  ): Promise<IssueStockAvailabilityLine[]> {
    const neededByKey = new Map<string, number>();
    const availableByKey = new Map<string, number>();

    for (const line of lines) {
      const key = this.stockKey(line);
      neededByKey.set(key, (neededByKey.get(key) ?? 0) + line.quantity);
      if (!availableByKey.has(key)) {
        availableByKey.set(
          key,
          await this.availableQty(manager, businessId, line),
        );
      }
    }

    return lines.map((line) => {
      const key = this.stockKey(line);
      const available = availableByKey.get(key) ?? 0;
      const groupNeeded = neededByKey.get(key) ?? line.quantity;
      return {
        claimItemId: line.claimItemId,
        warehouseId: line.warehouseId,
        warehouseName: line.warehouseName,
        productId: line.productId,
        productName: line.productName,
        productFlavourId: line.productFlavourId,
        flavourName: line.flavourName,
        uomId: line.uomId,
        uomName: line.uomName,
        needed: line.quantity,
        available,
        covered: available >= groupNeeded,
      };
    });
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
      .leftJoinAndSelect('items.productFlavour', 'productFlavour')
      .leftJoinAndSelect('productFlavour.flavour', 'flavour')
      .leftJoinAndSelect('items.uom', 'uom')
      .leftJoinAndSelect('items.warehouse', 'warehouse')
      .where('claim.id = :claimId', { claimId })
      .andWhere('claim.businessId = :businessId', { businessId })
      .getOne();
    if (!claim) {
      throw new NotFoundException('Claim not found');
    }
    return claim;
  }
}
