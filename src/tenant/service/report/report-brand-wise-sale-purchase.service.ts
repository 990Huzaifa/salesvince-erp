import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ProductBrand } from 'src/tenant-db/entities/product.entity';
import { SaleInvoiceItem } from 'src/tenant-db/entities/sale-invoice.entity';
import { PurchaseInvoiceItem } from 'src/tenant-db/entities/purchase-invoice.entity';
import { SaleItemType } from 'src/tenant-db/entities/sale-item-type';
import { ActivityLogService } from '../activity-log.service';
import {
  loadApprovedPurchaseReturnLines,
  loadApprovedSaleReturnLines,
  MatchedReturnLine,
} from './report-returns.helper';
import {
  assertBusinessId,
  endOfDay,
  parseDateRange,
  resolvePagination,
  roundAmount,
  startOfDay,
} from './report-query.helper';

const TOP_BRANDS_LIMIT = 8;
const SALE_SHARE_TOP_LIMIT = 5;
const UNBRANDED_KEY = '__unbranded__';

type BrandWiseOptions = {
  brandId?: string;
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
  recordActivity?: boolean;
};

type BrandAggregateRow = {
  brandId: string | null;
  brandName: string | null;
  invoiceCount: string | number;
  quantity: string | number;
  amount: string | number;
};

type DailyAggregateRow = {
  invoiceDate: Date | string;
  amount: string | number;
};

type BrandWiseRow = {
  brandId: string | null;
  brandName: string;
  purchaseQty: number;
  saleQty: number;
  purchaseInvoices: number;
  saleInvoices: number;
  purchaseAmount: number;
  saleAmount: number;
  netQty: number;
  difference: number;
  sellThrough: number;
};

type BrandHighlight = {
  brandId: string | null;
  brandName: string;
  purchaseQty: number;
  saleQty: number;
  purchaseAmount: number;
  saleAmount: number;
  netQty: number;
  difference: number;
  sellThrough: number;
} | null;

type SaleShareNamedRow = {
  brandId: string | null;
  brandName: string;
  saleAmount: number;
};

type SaleShareOthersRow = {
  brandId: null;
  brandName: 'Others';
  brandCount: number;
  saleAmount: number;
};

type SaleShareRow = SaleShareNamedRow | SaleShareOthersRow;

type DailyTrendRow = {
  date: string;
  purchaseAmount: number;
  saleAmount: number;
};

type BrandWiseTotals = {
  brandCount: number;
  purchaseQty: number;
  saleQty: number;
  purchaseInvoices: number;
  saleInvoices: number;
  purchaseAmount: number;
  saleAmount: number;
  netQty: number;
  difference: number;
  sellThrough: number;
};

type BrandBucket = {
  brandId: string | null;
  brandName: string;
  purchaseQty: number;
  saleQty: number;
  purchaseInvoices: number;
  saleInvoices: number;
  purchaseAmount: number;
  saleAmount: number;
};

@Injectable()
export class ReportBrandWiseSalePurchaseService {
  constructor(private readonly activityLogService: ActivityLogService) {}

  async getBrandWiseSalePurchase(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: BrandWiseOptions,
    actorUserId: string,
  ) {
    const scopedBusinessId = assertBusinessId(businessId);
    const { startDate, endDate } = parseDateRange(
      options.startDate,
      options.endDate,
    );
    const brandId = options.brandId?.trim() || undefined;

    if (brandId) {
      await this.assertBrand(tenantDb, scopedBusinessId, brandId);
    }

    const filters = { brandId, startDate, endDate };

    const [
      saleBrandRows,
      purchaseBrandRows,
      saleDailyRows,
      purchaseDailyRows,
      saleReturnLines,
      purchaseReturnLines,
      saleInvoiceCount,
      purchaseInvoiceCount,
    ] = await Promise.all([
      this.loadBrandAggregates(tenantDb, scopedBusinessId, 'SALE', filters),
      this.loadBrandAggregates(tenantDb, scopedBusinessId, 'PURCHASE', filters),
      this.loadDailyAggregates(tenantDb, scopedBusinessId, 'SALE', filters),
      this.loadDailyAggregates(tenantDb, scopedBusinessId, 'PURCHASE', filters),
      loadApprovedSaleReturnLines(tenantDb, scopedBusinessId, {
        startDate,
        endDate,
        brandId,
      }),
      loadApprovedPurchaseReturnLines(tenantDb, scopedBusinessId, {
        startDate,
        endDate,
        brandId,
      }),
      this.loadInvoiceCount(tenantDb, scopedBusinessId, 'SALE', filters),
      this.loadInvoiceCount(tenantDb, scopedBusinessId, 'PURCHASE', filters),
    ]);

    const buckets = new Map<string, BrandBucket>();
    this.applyBrandAggregates(buckets, saleBrandRows, 'SALE');
    this.applyBrandAggregates(buckets, purchaseBrandRows, 'PURCHASE');
    this.applyReturnLines(buckets, saleReturnLines, 'SALE');
    this.applyReturnLines(buckets, purchaseReturnLines, 'PURCHASE');

    const allRows = [...buckets.values()]
      .map((bucket) => this.toBrandRow(bucket))
      .filter(
        (row) =>
          row.saleAmount !== 0 ||
          row.purchaseAmount !== 0 ||
          row.saleQty !== 0 ||
          row.purchaseQty !== 0,
      )
      .sort((left, right) => right.saleAmount - left.saleAmount);

    const totals = this.buildTotals(
      allRows,
      saleInvoiceCount,
      purchaseInvoiceCount,
    );
    const dailyTrend = this.buildDailyTrend(
      saleDailyRows,
      purchaseDailyRows,
      saleReturnLines,
      purchaseReturnLines,
    );
    const topBrands = allRows.slice(0, TOP_BRANDS_LIMIT).map((row) => ({
      brandId: row.brandId,
      brandName: row.brandName,
      purchaseAmount: row.purchaseAmount,
      saleAmount: row.saleAmount,
    }));
    const saleShare = this.buildSaleShare(allRows);
    const highlights = {
      topSaleBrand: this.toHighlight(this.findTopRow(allRows, 'saleAmount')),
      topPurchaseBrand: this.toHighlight(
        this.findTopRow(allRows, 'purchaseAmount'),
      ),
      topSellThroughBrand: this.toHighlight(
        this.findTopRow(
          allRows.filter((row) => row.purchaseQty > 0),
          'sellThrough',
        ),
      ),
      topStockBuildBrand: this.toHighlight(this.findTopRow(allRows, 'netQty')),
    };

    const { page, limit, skip } = resolvePagination(options.page, options.limit);
    const rows = allRows.slice(skip, skip + limit);

    if (options.recordActivity !== false) {
      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: actorUserId,
        businessId: scopedBusinessId,
        action: 'BRAND_WISE_SALE_PURCHASE_REPORT_VIEWED',
        description: 'Brand wise sale/purchase analysis report viewed',
        metadata: {
          brandId: brandId ?? null,
          startDate: options.startDate ?? null,
          endDate: options.endDate ?? null,
          totals,
        },
      });
    }

    return {
      filters: {
        brandId: brandId ?? null,
        startDate: options.startDate ?? null,
        endDate: options.endDate ?? null,
      },
      totals,
      highlights,
      topBrands,
      saleShare,
      dailyTrend,
      rows,
      meta: {
        page,
        limit,
        total: totals.brandCount,
        lastPage: Math.max(1, Math.ceil(totals.brandCount / limit) || 1),
      },
    };
  }

  private async loadBrandAggregates(
    tenantDb: DataSource,
    businessId: string,
    kind: 'SALE' | 'PURCHASE',
    filters: { brandId?: string; startDate?: Date; endDate?: Date },
  ): Promise<BrandAggregateRow[]> {
    return this.createItemQuery(tenantDb, businessId, kind, filters)
      .select('product.brandId', 'brandId')
      .addSelect('brand.name', 'brandName')
      .addSelect('COUNT(DISTINCT invoice.id)', 'invoiceCount')
      .addSelect('COALESCE(SUM(item.quantity), 0)', 'quantity')
      .addSelect('COALESCE(SUM(item.totalAmount), 0)', 'amount')
      .groupBy('product.brandId')
      .addGroupBy('brand.name')
      .getRawMany<BrandAggregateRow>();
  }

  private async loadDailyAggregates(
    tenantDb: DataSource,
    businessId: string,
    kind: 'SALE' | 'PURCHASE',
    filters: { brandId?: string; startDate?: Date; endDate?: Date },
  ): Promise<DailyAggregateRow[]> {
    return this.createItemQuery(tenantDb, businessId, kind, filters)
      .select('invoice.invoiceDate', 'invoiceDate')
      .addSelect('COALESCE(SUM(item.totalAmount), 0)', 'amount')
      .groupBy('invoice.invoiceDate')
      .getRawMany<DailyAggregateRow>();
  }

  private async loadInvoiceCount(
    tenantDb: DataSource,
    businessId: string,
    kind: 'SALE' | 'PURCHASE',
    filters: { brandId?: string; startDate?: Date; endDate?: Date },
  ): Promise<number> {
    const row = await this.createItemQuery(tenantDb, businessId, kind, filters)
      .select('COUNT(DISTINCT invoice.id)', 'invoiceCount')
      .getRawOne<{ invoiceCount: string | number }>();
    return Number(row?.invoiceCount ?? 0);
  }

  private createItemQuery(
    tenantDb: DataSource,
    businessId: string,
    kind: 'SALE' | 'PURCHASE',
    filters: { brandId?: string; startDate?: Date; endDate?: Date },
  ) {
    const ItemEntity = kind === 'SALE' ? SaleInvoiceItem : PurchaseInvoiceItem;
    const invoiceRelation = kind === 'SALE' ? 'saleInvoice' : 'purchaseInvoice';

    const qb = tenantDb
      .getRepository(ItemEntity)
      .createQueryBuilder('item')
      .innerJoin(`item.${invoiceRelation}`, 'invoice')
      .innerJoin('item.product', 'product')
      .leftJoin('product.brand', 'brand')
      .where('invoice.businessId = :businessId', { businessId })
      .andWhere('invoice.deletedAt IS NULL')
      .andWhere('item.deletedAt IS NULL')
      .andWhere('item.productId IS NOT NULL');

    if (kind === 'SALE') {
      qb.andWhere('(item.itemType IS NULL OR item.itemType = :itemType)', {
        itemType: SaleItemType.PRODUCT,
      });
    }
    if (filters.brandId) {
      qb.andWhere('product.brandId = :brandId', { brandId: filters.brandId });
    }
    if (filters.startDate) {
      qb.andWhere('invoice.invoiceDate >= :startDate', {
        startDate: startOfDay(filters.startDate),
      });
    }
    if (filters.endDate) {
      qb.andWhere('invoice.invoiceDate <= :endDate', {
        endDate: endOfDay(filters.endDate),
      });
    }

    return qb;
  }

  private applyBrandAggregates(
    buckets: Map<string, BrandBucket>,
    rows: BrandAggregateRow[],
    kind: 'SALE' | 'PURCHASE',
  ) {
    for (const row of rows) {
      const bucket = this.getBucket(buckets, row.brandId, row.brandName);
      if (kind === 'SALE') {
        bucket.saleInvoices += Number(row.invoiceCount ?? 0);
        bucket.saleQty = this.roundQty(bucket.saleQty + Number(row.quantity ?? 0));
        bucket.saleAmount = roundAmount(
          bucket.saleAmount + Number(row.amount ?? 0),
        );
      } else {
        bucket.purchaseInvoices += Number(row.invoiceCount ?? 0);
        bucket.purchaseQty = this.roundQty(
          bucket.purchaseQty + Number(row.quantity ?? 0),
        );
        bucket.purchaseAmount = roundAmount(
          bucket.purchaseAmount + Number(row.amount ?? 0),
        );
      }
    }
  }

  private applyReturnLines(
    buckets: Map<string, BrandBucket>,
    lines: MatchedReturnLine[],
    kind: 'SALE' | 'PURCHASE',
  ) {
    for (const line of lines) {
      const bucket = this.getBucket(buckets, line.brandId, null);
      if (kind === 'SALE') {
        bucket.saleQty = this.roundQty(bucket.saleQty - Number(line.quantity ?? 0));
        bucket.saleAmount = roundAmount(
          bucket.saleAmount - Number(line.grossAmount ?? 0),
        );
      } else {
        bucket.purchaseQty = this.roundQty(
          bucket.purchaseQty - Number(line.quantity ?? 0),
        );
        bucket.purchaseAmount = roundAmount(
          bucket.purchaseAmount - Number(line.grossAmount ?? 0),
        );
      }
    }
  }

  private getBucket(
    buckets: Map<string, BrandBucket>,
    brandId: string | null | undefined,
    brandName: string | null | undefined,
  ): BrandBucket {
    const key = brandId || UNBRANDED_KEY;
    const existing = buckets.get(key);
    if (existing) {
      if (!existing.brandName || existing.brandName === 'Unbranded') {
        existing.brandName = this.brandDisplayName(brandId ?? null, brandName);
      }
      return existing;
    }

    const bucket: BrandBucket = {
      brandId: brandId ?? null,
      brandName: this.brandDisplayName(brandId ?? null, brandName),
      purchaseQty: 0,
      saleQty: 0,
      purchaseInvoices: 0,
      saleInvoices: 0,
      purchaseAmount: 0,
      saleAmount: 0,
    };
    buckets.set(key, bucket);
    return bucket;
  }

  private toBrandRow(bucket: BrandBucket): BrandWiseRow {
    const purchaseQty = this.roundQty(bucket.purchaseQty);
    const saleQty = this.roundQty(bucket.saleQty);
    const purchaseAmount = roundAmount(bucket.purchaseAmount);
    const saleAmount = roundAmount(bucket.saleAmount);
    return {
      brandId: bucket.brandId,
      brandName: bucket.brandName,
      purchaseQty,
      saleQty,
      purchaseInvoices: bucket.purchaseInvoices,
      saleInvoices: bucket.saleInvoices,
      purchaseAmount,
      saleAmount,
      netQty: this.roundQty(purchaseQty - saleQty),
      difference: roundAmount(saleAmount - purchaseAmount),
      sellThrough:
        purchaseQty > 0 ? roundAmount((saleQty / purchaseQty) * 100) : 0,
    };
  }

  private buildTotals(
    rows: BrandWiseRow[],
    saleInvoices: number,
    purchaseInvoices: number,
  ): BrandWiseTotals {
    let purchaseQty = 0;
    let saleQty = 0;
    let purchaseAmount = 0;
    let saleAmount = 0;

    for (const row of rows) {
      purchaseQty = this.roundQty(purchaseQty + row.purchaseQty);
      saleQty = this.roundQty(saleQty + row.saleQty);
      purchaseAmount = roundAmount(purchaseAmount + row.purchaseAmount);
      saleAmount = roundAmount(saleAmount + row.saleAmount);
    }

    return {
      brandCount: rows.length,
      purchaseQty,
      saleQty,
      purchaseInvoices,
      saleInvoices,
      purchaseAmount,
      saleAmount,
      netQty: this.roundQty(purchaseQty - saleQty),
      difference: roundAmount(saleAmount - purchaseAmount),
      sellThrough:
        purchaseQty > 0 ? roundAmount((saleQty / purchaseQty) * 100) : 0,
    };
  }

  private buildDailyTrend(
    saleRows: DailyAggregateRow[],
    purchaseRows: DailyAggregateRow[],
    saleReturns: MatchedReturnLine[],
    purchaseReturns: MatchedReturnLine[],
  ): DailyTrendRow[] {
    const byDate = new Map<string, { purchaseAmount: number; saleAmount: number }>();

    const ensure = (date: string) => {
      const existing = byDate.get(date) ?? { purchaseAmount: 0, saleAmount: 0 };
      byDate.set(date, existing);
      return existing;
    };

    for (const row of saleRows) {
      const date = this.formatDateOnly(row.invoiceDate);
      if (!date) continue;
      const bucket = ensure(date);
      bucket.saleAmount = roundAmount(bucket.saleAmount + Number(row.amount ?? 0));
    }
    for (const row of purchaseRows) {
      const date = this.formatDateOnly(row.invoiceDate);
      if (!date) continue;
      const bucket = ensure(date);
      bucket.purchaseAmount = roundAmount(
        bucket.purchaseAmount + Number(row.amount ?? 0),
      );
    }
    for (const line of saleReturns) {
      const date = this.formatDateOnly(line.returnDate);
      if (!date) continue;
      const bucket = ensure(date);
      bucket.saleAmount = roundAmount(
        bucket.saleAmount - Number(line.grossAmount ?? 0),
      );
    }
    for (const line of purchaseReturns) {
      const date = this.formatDateOnly(line.returnDate);
      if (!date) continue;
      const bucket = ensure(date);
      bucket.purchaseAmount = roundAmount(
        bucket.purchaseAmount - Number(line.grossAmount ?? 0),
      );
    }

    return [...byDate.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, values]) => ({
        date,
        purchaseAmount: values.purchaseAmount,
        saleAmount: values.saleAmount,
      }));
  }

  private buildSaleShare(rows: BrandWiseRow[]): SaleShareRow[] {
    const ranked = [...rows].sort((left, right) => right.saleAmount - left.saleAmount);
    const top = ranked.slice(0, SALE_SHARE_TOP_LIMIT);
    const share: SaleShareRow[] = top.map((row) => ({
      brandId: row.brandId,
      brandName: row.brandName,
      saleAmount: Math.max(row.saleAmount, 0),
    }));

    if (ranked.length <= SALE_SHARE_TOP_LIMIT) {
      return share;
    }

    const remaining = ranked.slice(SALE_SHARE_TOP_LIMIT);
    share.push({
      brandId: null,
      brandName: 'Others',
      brandCount: remaining.length,
      saleAmount: roundAmount(
        remaining.reduce((sum, row) => sum + Math.max(row.saleAmount, 0), 0),
      ),
    });
    return share;
  }

  private findTopRow(
    rows: BrandWiseRow[],
    key: keyof Pick<
      BrandWiseRow,
      'saleAmount' | 'purchaseAmount' | 'sellThrough' | 'netQty'
    >,
  ): BrandWiseRow | null {
    if (!rows.length) {
      return null;
    }
    return [...rows].sort((left, right) => Number(right[key]) - Number(left[key]))[0];
  }

  private toHighlight(row: BrandWiseRow | null): BrandHighlight {
    if (!row) {
      return null;
    }
    return {
      brandId: row.brandId,
      brandName: row.brandName,
      purchaseQty: row.purchaseQty,
      saleQty: row.saleQty,
      purchaseAmount: row.purchaseAmount,
      saleAmount: row.saleAmount,
      netQty: row.netQty,
      difference: row.difference,
      sellThrough: row.sellThrough,
    };
  }

  private brandDisplayName(
    brandId: string | null,
    brandName: string | null | undefined,
  ) {
    if (!brandId) {
      return 'Unbranded';
    }
    return brandName?.trim() || 'Unknown';
  }

  private roundQty(value: number): number {
    return Math.round(value * 1000) / 1000;
  }

  private formatDateOnly(value: Date | string | null | undefined): string | null {
    if (value == null) {
      return null;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
        return trimmed.slice(0, 10);
      }
      const parsed = new Date(trimmed);
      if (Number.isNaN(parsed.getTime())) {
        return null;
      }
      return this.toLocalDateString(parsed);
    }
    if (Number.isNaN(value.getTime())) {
      return null;
    }
    return this.toLocalDateString(value);
  }

  private toLocalDateString(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private async assertBrand(
    tenantDb: DataSource,
    businessId: string,
    brandId: string,
  ): Promise<void> {
    const brand = await tenantDb.getRepository(ProductBrand).findOne({
      where: { id: brandId, businessId },
    });
    if (!brand) {
      throw new BadRequestException('Brand not found');
    }
  }
}
