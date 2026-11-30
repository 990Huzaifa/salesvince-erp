import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import {
  OpeningStock,
  OpeningStockStatus,
} from 'src/tenant-db/entities/opening-stock.entity';
import {
  StockAdjustment,
  StockAdjustmentDirection,
  StockAdjustmentStatus,
} from 'src/tenant-db/entities/stock-adjustment.entity';
import {
  AccountTransactionReferenceType,
  Transaction,
} from 'src/tenant-db/entities/transaction.entity';
import { resolveInventoryControlAccount } from 'src/tenant-db/helpers/sales-revenue-chart-of-account.helper';
import { recalculateAccountLedgerBalances } from 'src/tenant-db/helpers/ledger-balance-recalculation.helper';
import {
  REPAIR_INVENTORY_LEDGER_CONFIRM,
  RepairInventoryLedgerDto,
} from '../dto/transaction/repair-inventory-ledger.dto';
import { ActivityLogService } from './activity-log.service';
import { TransactionService } from './transaction.service';

type RepairAction =
  | 'would_post'
  | 'posted'
  | 'skipped_existing'
  | 'skipped_zero'
  | 'skipped_decrease_no_cost';

type RepairItemResult = {
  kind: 'OPENING_STOCK' | 'STOCK_ADJUSTMENT';
  id: string;
  number: string;
  transactionDate: string;
  debitAmount: number;
  creditAmount: number;
  action: RepairAction;
  note?: string;
};

@Injectable()
export class InventoryLedgerRepairService {
  constructor(
    private readonly transactionService: TransactionService,
    private readonly activityLogService: ActivityLogService,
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

  private toDateKey(value: Date): string {
    return new Date(value).toISOString().slice(0, 10);
  }

  private resolveMode(dto: RepairInventoryLedgerDto): { dryRun: boolean } {
    const dryRun = dto.dryRun !== false;
    if (!dryRun && dto.confirm !== REPAIR_INVENTORY_LEDGER_CONFIRM) {
      throw new BadRequestException(
        `Apply mode requires confirm="${REPAIR_INVENTORY_LEDGER_CONFIRM}". Run dryRun first.`,
      );
    }
    return { dryRun };
  }

  private computeOpeningAmount(opening: OpeningStock): number {
    let total = 0;
    for (const item of opening.items ?? []) {
      total +=
        Number(item.quantity ?? 0) * Number(item.purchaseUnitPrice ?? 0);
    }
    return this.roundAmount(total);
  }

  private computeAdjustmentAmounts(adjustment: StockAdjustment): {
    increaseAmount: number;
    decreaseAmount: number;
    decreaseMissingCost: boolean;
  } {
    let increaseAmount = 0;
    let decreaseAmount = 0;
    let decreaseMissingCost = false;

    for (const item of adjustment.items ?? []) {
      const qty = Number(item.quantity ?? 0);
      const unitPrice = Number(item.purchaseUnitPrice ?? 0);
      if (item.direction === StockAdjustmentDirection.INCREASE) {
        increaseAmount += qty * unitPrice;
        continue;
      }
      if (item.direction === StockAdjustmentDirection.DECREASE) {
        if (item.purchaseUnitPrice == null) {
          decreaseMissingCost = true;
          continue;
        }
        decreaseAmount += qty * unitPrice;
      }
    }

    return {
      increaseAmount: this.roundAmount(increaseAmount),
      decreaseAmount: this.roundAmount(decreaseAmount),
      decreaseMissingCost,
    };
  }

  private async loadExistingReferenceIds(
    manager: EntityManager,
    businessId: string,
    referenceType: AccountTransactionReferenceType,
    referenceIds: string[],
  ): Promise<Set<string>> {
    if (!referenceIds.length) {
      return new Set();
    }

    const rows = await manager.getRepository(Transaction).find({
      where: {
        businessId,
        referenceType,
        referenceId: In(referenceIds),
      },
      select: ['referenceId'],
    });

    return new Set(
      rows
        .map((row) => row.referenceId)
        .filter((id): id is string => Boolean(id)),
    );
  }

  async repair(
    tenantDb: DataSource,
    businessId: string | undefined,
    actorUserId: string,
    dto: RepairInventoryLedgerDto,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const { dryRun } = this.resolveMode(dto ?? {});

    const result = await tenantDb.transaction(async (manager) => {
      const inventory = await resolveInventoryControlAccount(
        manager,
        scopedBusinessId,
      );

      const openings = await manager.getRepository(OpeningStock).find({
        where: {
          businessId: scopedBusinessId,
          status: OpeningStockStatus.APPROVED,
          deletedAt: IsNull(),
        },
        relations: ['items'],
        order: { openingDate: 'ASC', createdAt: 'ASC' },
      });

      const adjustments = await manager.getRepository(StockAdjustment).find({
        where: {
          businessId: scopedBusinessId,
          status: StockAdjustmentStatus.APPROVED,
          deletedAt: IsNull(),
        },
        relations: ['items'],
        order: { adjustmentDate: 'ASC', createdAt: 'ASC' },
      });

      const existingOpenings = await this.loadExistingReferenceIds(
        manager,
        scopedBusinessId,
        AccountTransactionReferenceType.OPENING_STOCK,
        openings.map((row) => row.id),
      );
      const existingAdjustments = await this.loadExistingReferenceIds(
        manager,
        scopedBusinessId,
        AccountTransactionReferenceType.STOCK_ADJUSTMENT,
        adjustments.map((row) => row.id),
      );

      const items: RepairItemResult[] = [];
      let postedCount = 0;
      let wouldPostCount = 0;
      let skippedExistingCount = 0;
      let skippedZeroCount = 0;
      let skippedDecreaseNoCostCount = 0;

      const candidates: Array<{
        sortDate: Date;
        sortKey: number;
        run: () => Promise<void>;
      }> = [];

      for (const opening of openings) {
        candidates.push({
          sortDate: new Date(opening.openingDate),
          sortKey: 0,
          run: async () => {
            const amount = this.computeOpeningAmount(opening);
            const transactionDate = this.toDateKey(opening.openingDate);

            if (existingOpenings.has(opening.id)) {
              skippedExistingCount += 1;
              items.push({
                kind: 'OPENING_STOCK',
                id: opening.id,
                number: opening.openingNumber,
                transactionDate,
                debitAmount: amount,
                creditAmount: 0,
                action: 'skipped_existing',
              });
              return;
            }

            if (amount <= 0) {
              skippedZeroCount += 1;
              items.push({
                kind: 'OPENING_STOCK',
                id: opening.id,
                number: opening.openingNumber,
                transactionDate,
                debitAmount: 0,
                creditAmount: 0,
                action: 'skipped_zero',
              });
              return;
            }

            if (!dryRun) {
              await this.transactionService.postDirectLedgerEntry(manager, {
                businessId: scopedBusinessId,
                chartOfAccountId: inventory.id,
                referenceType: AccountTransactionReferenceType.OPENING_STOCK,
                referenceId: opening.id,
                transactionDate: new Date(opening.openingDate),
                description: `Opening stock ${opening.openingNumber}`,
                debitAmount: amount,
              });
              postedCount += 1;
            } else {
              wouldPostCount += 1;
            }

            items.push({
              kind: 'OPENING_STOCK',
              id: opening.id,
              number: opening.openingNumber,
              transactionDate,
              debitAmount: amount,
              creditAmount: 0,
              action: dryRun ? 'would_post' : 'posted',
            });
          },
        });
      }

      for (const adjustment of adjustments) {
        candidates.push({
          sortDate: new Date(adjustment.adjustmentDate),
          sortKey: 1,
          run: async () => {
            const { increaseAmount, decreaseAmount, decreaseMissingCost } =
              this.computeAdjustmentAmounts(adjustment);
            const transactionDate = this.toDateKey(adjustment.adjustmentDate);

            if (existingAdjustments.has(adjustment.id)) {
              skippedExistingCount += 1;
              items.push({
                kind: 'STOCK_ADJUSTMENT',
                id: adjustment.id,
                number: adjustment.adjustmentNumber,
                transactionDate,
                debitAmount: increaseAmount,
                creditAmount: decreaseAmount,
                action: 'skipped_existing',
              });
              return;
            }

            if (decreaseMissingCost && decreaseAmount <= 0) {
              const hasDecrease = (adjustment.items ?? []).some(
                (item) =>
                  item.direction === StockAdjustmentDirection.DECREASE,
              );
              if (hasDecrease && increaseAmount <= 0) {
                skippedDecreaseNoCostCount += 1;
                items.push({
                  kind: 'STOCK_ADJUSTMENT',
                  id: adjustment.id,
                  number: adjustment.adjustmentNumber,
                  transactionDate,
                  debitAmount: 0,
                  creditAmount: 0,
                  action: 'skipped_decrease_no_cost',
                  note: 'Decrease lines have no purchaseUnitPrice; live approve uses batch cost which cannot be reconstructed here',
                });
                return;
              }
            }

            if (increaseAmount <= 0 && decreaseAmount <= 0) {
              skippedZeroCount += 1;
              items.push({
                kind: 'STOCK_ADJUSTMENT',
                id: adjustment.id,
                number: adjustment.adjustmentNumber,
                transactionDate,
                debitAmount: 0,
                creditAmount: 0,
                action: decreaseMissingCost
                  ? 'skipped_decrease_no_cost'
                  : 'skipped_zero',
                note: decreaseMissingCost
                  ? 'Decrease lines have no purchaseUnitPrice; increase was also zero'
                  : undefined,
              });
              return;
            }

            if (!dryRun) {
              if (increaseAmount > 0) {
                await this.transactionService.postDirectLedgerEntry(manager, {
                  businessId: scopedBusinessId,
                  chartOfAccountId: inventory.id,
                  referenceType:
                    AccountTransactionReferenceType.STOCK_ADJUSTMENT,
                  referenceId: adjustment.id,
                  transactionDate: new Date(adjustment.adjustmentDate),
                  description: `Stock adjustment ${adjustment.adjustmentNumber} (increase)`,
                  debitAmount: increaseAmount,
                });
              }
              if (decreaseAmount > 0) {
                await this.transactionService.postDirectLedgerEntry(manager, {
                  businessId: scopedBusinessId,
                  chartOfAccountId: inventory.id,
                  referenceType:
                    AccountTransactionReferenceType.STOCK_ADJUSTMENT,
                  referenceId: adjustment.id,
                  transactionDate: new Date(adjustment.adjustmentDate),
                  description: `Stock adjustment ${adjustment.adjustmentNumber} (decrease)`,
                  creditAmount: decreaseAmount,
                });
              }
              postedCount += 1;
            } else {
              wouldPostCount += 1;
            }

            items.push({
              kind: 'STOCK_ADJUSTMENT',
              id: adjustment.id,
              number: adjustment.adjustmentNumber,
              transactionDate,
              debitAmount: increaseAmount,
              creditAmount: decreaseAmount,
              action: dryRun ? 'would_post' : 'posted',
              note:
                decreaseMissingCost && decreaseAmount <= 0
                  ? 'Some decrease lines skipped (no purchaseUnitPrice)'
                  : undefined,
            });
          },
        });
      }

      candidates.sort((a, b) => {
        const dateDiff = a.sortDate.getTime() - b.sortDate.getTime();
        if (dateDiff !== 0) {
          return dateDiff;
        }
        return a.sortKey - b.sortKey;
      });

      for (const candidate of candidates) {
        await candidate.run();
      }

      let inventoryRecalc: {
        updatedCount: number;
        closingBalance: number;
      } | null = null;

      if (!dryRun) {
        inventoryRecalc = await recalculateAccountLedgerBalances(manager, {
          businessId: scopedBusinessId,
          account: inventory,
          chartOfAccountId: inventory.id,
        });
      }

      return {
        inventoryAccountId: inventory.id,
        inventoryAccountCode: inventory.code,
        inventoryAccountName: inventory.name,
        dryRun,
        summary: {
          openingDocs: openings.length,
          adjustmentDocs: adjustments.length,
          postedCount,
          wouldPostCount,
          skippedExistingCount,
          skippedZeroCount,
          skippedDecreaseNoCostCount,
        },
        inventoryRecalc,
        items,
      };
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: dryRun
        ? 'INVENTORY_LEDGER_REPAIR_DRY_RUN'
        : 'INVENTORY_LEDGER_REPAIR_APPLIED',
      description: dryRun
        ? `Inventory ledger repair dry-run (${result.summary.wouldPostCount} would post)`
        : `Inventory ledger repair applied (${result.summary.postedCount} docs posted)`,
      metadata: {
        dryRun,
        summary: result.summary,
        inventoryAccountId: result.inventoryAccountId,
        closingBalance: result.inventoryRecalc?.closingBalance ?? null,
      },
    });

    return {
      message: dryRun
        ? 'Inventory ledger repair dry-run completed (no writes)'
        : 'Inventory ledger repair applied; inventory ledger recalculated',
      ...result,
    };
  }
}
