import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, In, IsNull } from 'typeorm';
import {
  ChartOfAccount,
  ChartOfAccountKind,
} from 'src/tenant-db/entities/chart-of-account.entity';
import { COA_PARENT_CODES } from 'src/tenant-db/chart-of-accounts/constants/coa-parent-codes';
import { Party, PartyType } from 'src/tenant-db/entities/party.entity';
import {
  AccountTransactionReferenceType,
  Transaction,
} from 'src/tenant-db/entities/transaction.entity';
import { Employee } from 'src/tenant-db/entities/hr/employee.entity';
import {
  SaleInvoice,
  SaleInvoiceItem,
} from 'src/tenant-db/entities/sale-invoice.entity';
import { SaleOrderItem } from 'src/tenant-db/entities/sale-order.entity';
import { Product } from 'src/tenant-db/entities/product.entity';
import { SaleItemType } from 'src/tenant-db/entities/sale-item-type';
import {
  PurchaseInvoice,
  PurchaseInvoiceItem,
} from 'src/tenant-db/entities/purchase-invoice.entity';
import { ActivityLogService } from './activity-log.service';
import { MasterGeoHelperService } from './master-geo-helper.service';
import { paginateItems } from './report/report-query.helper';
import {
  loadApprovedPurchaseReturnLines,
  loadApprovedSaleReturnLines,
  MatchedReturnLine,
} from './report/report-returns.helper';
import { ReportProfitViewType } from '../dto/report/report-profit.query.dto';

type BalanceRow = {
  chartOfAccountId: string;
  currentBalance: string | number | null;
};

type ReportAccountType = 'CASH' | 'BANK';

type PartyBalanceMode = 'CUSTOMER' | 'VENDOR';

type PaginationOptions = {
  page?: number;
  limit?: number;
};

type ReportListOptions = PaginationOptions & {
  recordActivity?: boolean;
  cityId?: string | number;
};

type ProfitReportOptions = {
  type?: ReportProfitViewType;
  startDate?: string;
  endDate?: string;
} & PaginationOptions;

type InvoiceSummaryReportOptions = {
  startDate?: string;
  endDate?: string;
  partyId?: string;
  cityId?: string;
  brandId?: string;
  productId?: string;
} & PaginationOptions;

type InvoiceSummaryTotals = {
  invoiceCount: number;
  totalAmount: number;
  totalTaxAmount: number;
  totalDiscountAmount: number;
};

type InvoiceSummaryAggregateRow = {
  invoiceCount: string;
  totalAmount: string;
  totalTaxAmount: string;
  totalDiscountAmount: string;
};

type InvoiceSummaryPartyRow = InvoiceSummaryAggregateRow & {
  partyId: string;
  partyCode: string;
  partyName: string;
  cityId: string | null;
};

type InvoiceSummaryCityRow = InvoiceSummaryAggregateRow & {
  cityId: string | null;
};

type InvoiceSummaryBrandRow = InvoiceSummaryAggregateRow & {
  brandId: string | null;
  brandName: string | null;
};

type InvoiceSummaryKind = 'SALE' | 'PURCHASE';

type InvoiceSummaryFilters = {
  startDate?: Date;
  endDate?: Date;
  partyId?: string;
  cityId?: string;
  brandId?: string;
  productId?: string;
};

type InvoiceSummaryItemWiseRow = {
  productId: string;
  productCode: string;
  productName: string;
  uomId: string | null;
  uomName: string | null;
  quantity: number;
  totalAmount: number;
  minRate: number;
  maxRate: number;
  avgRate: number;
  purchaseAmount: number;
  saleCount: number;
  lastSaleDate: string | null;
};

type InvoiceSummarySaleHistoryRow = {
  id: string;
  saleDate: string | null;
  invoiceNumber: string;
  partyName: string;
  productId: string;
  productCode: string;
  productName: string;
  quantity: number;
  uomName: string | null;
  rate: number;
  totalAmount: number;
  purchaseAmount: number;
};

type SalesItemLineRow = {
  id: string;
  invoiceNumber: string;
  invoiceDate: Date | string;
  saleOrderId: string;
  partyName: string;
  productId: string;
  productCode: string | null;
  productName: string | null;
  uomId: string | null;
  uomName: string | null;
  productFlavourId: string | null;
  quantity: string | number;
  saleUnitPrice: string | number;
  totalAmount: string | number;
};

type CostSnapshot = {
  purchaseUnitPrice: number;
  quantity: number;
};

@Injectable()
export class ReportService {
  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly masterGeoHelperService: MasterGeoHelperService,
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

  private parseDateParam(value: string, field: string): Date {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`Invalid ${field}`);
    }
    return parsed;
  }

  private parseDateRange(
    startDateStr?: string,
    endDateStr?: string,
  ): { startDate?: Date; endDate?: Date } {
    const startDate = startDateStr
      ? this.parseDateParam(startDateStr, 'startDate')
      : undefined;
    const endDate = endDateStr
      ? this.parseDateParam(endDateStr, 'endDate')
      : undefined;

    if (startDate && endDate && startDate > endDate) {
      throw new BadRequestException(
        'startDate must be on or before endDate',
      );
    }

    return { startDate, endDate };
  }

  private accountTypeFromParentCode(parentCode: string | null): ReportAccountType {
    return parentCode === COA_PARENT_CODES.BANK ? 'BANK' : 'CASH';
  }

  private async getLatestBalanceMap(
    tenantDb: DataSource,
    businessId: string,
    accountIds: string[],
  ): Promise<Map<string, number>> {
    if (accountIds.length === 0) {
      return new Map();
    }

    const rows = await tenantDb
      .getRepository(Transaction)
      .createQueryBuilder('tx')
      .distinctOn(['tx.chartOfAccountId'])
      .select('tx.chartOfAccountId', 'chartOfAccountId')
      .addSelect('tx.currentBalance', 'currentBalance')
      .where('tx.businessId = :businessId', { businessId })
      .andWhere('tx.chartOfAccountId IN (:...accountIds)', { accountIds })
      .orderBy('tx.chartOfAccountId', 'ASC')
      .addOrderBy('tx.transactionDate', 'DESC')
      .addOrderBy('tx.createdAt', 'DESC')
      .addOrderBy('tx.id', 'DESC')
      .getRawMany<BalanceRow>();

    return new Map(
      rows.map((row) => [
        row.chartOfAccountId,
        this.roundAmount(Number(row.currentBalance ?? 0)),
      ]),
    );
  }

  private async getOpeningBalanceMap(
    tenantDb: DataSource,
    businessId: string,
    accounts: ChartOfAccount[],
  ): Promise<Map<string, number>> {
    const accountIds = accounts.map((account) => account.id);
    if (accountIds.length === 0) {
      return new Map();
    }

    // First OPENING_BALANCE ledger row per account → its currentBalance is opening.
    const rows = await tenantDb
      .getRepository(Transaction)
      .createQueryBuilder('tx')
      .distinctOn(['tx.chartOfAccountId'])
      .select('tx.chartOfAccountId', 'chartOfAccountId')
      .addSelect('tx.currentBalance', 'currentBalance')
      .where('tx.businessId = :businessId', { businessId })
      .andWhere('tx.chartOfAccountId IN (:...accountIds)', { accountIds })
      .andWhere('tx.referenceType = :referenceType', {
        referenceType: AccountTransactionReferenceType.OPENING_BALANCE,
      })
      .orderBy('tx.chartOfAccountId', 'ASC')
      .addOrderBy('tx.transactionDate', 'ASC')
      .addOrderBy('tx.createdAt', 'ASC')
      .addOrderBy('tx.id', 'ASC')
      .getRawMany<BalanceRow>();

    return new Map(
      rows.map((row) => [
        row.chartOfAccountId,
        this.roundAmount(Number(row.currentBalance ?? 0)),
      ]),
    );
  }

  private mapPartyBalance(
    party: Party,
    account: ChartOfAccount | null,
    openingBalance: number,
    currentBalance: number,
    mode: PartyBalanceMode,
  ) {
    return {
      id: party.id,
      name: party.name,
      accId: account?.id ?? null,
      code: party.code,
      openingBalance,
      currentBalance,
      balanceType: mode,
    };
  }

  private mapEmployeeBalance(
    employee: Employee,
    account: ChartOfAccount | null,
    openingBalance: number,
    currentBalance: number,
  ) {
    return {
      id: employee.id,
      employeeCode: employee.employeeCode,
      fullName: employee.fullName,
      departmentName: employee.department?.name ?? null,
      designationName: employee.designation?.name ?? null,
      employeeStatus: employee.employeeStatus,
      accId: account?.id ?? null,
      accountCode: account?.code ?? null,
      openingBalance,
      currentBalance,
      balanceType: 'EMPLOYEE' as const,
    };
  }

  private saleLineKey(
    productId: string,
    uomId: string,
    productFlavourId?: string | null,
  ): string {
    return `${productId}:${uomId}:${productFlavourId ?? ''}`;
  }

  private mapAggregateTotals(
    row?: InvoiceSummaryAggregateRow | null,
  ): InvoiceSummaryTotals {
    return {
      invoiceCount: Number(row?.invoiceCount ?? 0),
      totalAmount: this.roundAmount(Number(row?.totalAmount ?? 0)),
      totalTaxAmount: this.roundAmount(Number(row?.totalTaxAmount ?? 0)),
      totalDiscountAmount: this.roundAmount(
        Number(row?.totalDiscountAmount ?? 0),
      ),
    };
  }

  private subtractReturnTotalsFromAggregate(
    row: InvoiceSummaryAggregateRow | null | undefined,
    returnLines: MatchedReturnLine[],
  ): InvoiceSummaryAggregateRow {
    const returnGross = returnLines.reduce(
      (sum, line) => sum + line.grossAmount,
      0,
    );
    const returnTax = returnLines.reduce((sum, line) => sum + line.taxAmount, 0);
    const returnDiscount = returnLines.reduce(
      (sum, line) => sum + line.discountAmount,
      0,
    );

    return {
      invoiceCount: String(row?.invoiceCount ?? 0),
      totalAmount: String(
        this.roundAmount(Number(row?.totalAmount ?? 0) - returnGross),
      ),
      totalTaxAmount: String(
        this.roundAmount(Number(row?.totalTaxAmount ?? 0) - returnTax),
      ),
      totalDiscountAmount: String(
        this.roundAmount(Number(row?.totalDiscountAmount ?? 0) - returnDiscount),
      ),
    };
  }

  private async resolveCityNameMap(
    cityIds: Array<string | null | undefined>,
  ): Promise<Map<string, string | null>> {
    const uniqueCityIds = [
      ...new Set(
        cityIds.filter((cityId): cityId is string => Boolean(cityId?.trim())),
      ),
    ];
    const cityNames = new Map<string, string | null>();

    await Promise.all(
      uniqueCityIds.map(async (cityId) => {
        cityNames.set(
          cityId,
          await this.masterGeoHelperService.getCityNameById(cityId),
        );
      }),
    );

    return cityNames;
  }

  private cityDisplayName(
    cityId: string | null | undefined,
    cityNames: Map<string, string | null>,
  ): string {
    if (!cityId) {
      return 'Unknown';
    }
    return cityNames.get(cityId) ?? 'Unknown';
  }

  private applyInvoiceSummaryFilters(
    qb: ReturnType<
      ReturnType<DataSource['getRepository']>['createQueryBuilder']
    >,
    alias: string,
    partyAlias: string,
    businessId: string,
    filters: InvoiceSummaryFilters,
    kind?: InvoiceSummaryKind,
  ) {
    qb.where(`${alias}.businessId = :businessId`, { businessId }).andWhere(
      `${alias}.deletedAt IS NULL`,
    );

    if (filters.startDate) {
      qb.andWhere(`${alias}.invoiceDate >= :startDate`, {
        startDate: filters.startDate,
      });
    }
    if (filters.endDate) {
      qb.andWhere(`${alias}.invoiceDate <= :endDate`, {
        endDate: filters.endDate,
      });
    }
    if (filters.partyId) {
      qb.andWhere(`${partyAlias}.id = :partyId`, {
        partyId: filters.partyId,
      });
    }
    if (filters.cityId) {
      qb.andWhere(`${partyAlias}.cityId = :cityId`, {
        cityId: filters.cityId,
      });
    }
    if ((filters.brandId || filters.productId) && kind) {
      const itemTable =
        kind === 'SALE' ? 'sale_invoice_items' : 'purchase_invoice_items';
      const invoiceFk =
        kind === 'SALE' ? 'saleInvoiceId' : 'purchaseInvoiceId';
      const itemConditions = [
        `item_filter."${invoiceFk}" = ${alias}.id`,
        `item_filter."deletedAt" IS NULL`,
      ];
      const itemParams: Record<string, string> = {};

      if (filters.productId) {
        itemConditions.push(`item_filter."productId" = :productId`);
        itemParams.productId = filters.productId;
      }
      if (filters.brandId) {
        itemConditions.push(`item_product."brandId" = :brandId`);
        itemParams.brandId = filters.brandId;
      }

      qb.andWhere(
        `EXISTS (
          SELECT 1
          FROM ${itemTable} item_filter
          INNER JOIN products item_product
            ON item_product.id = item_filter."productId"
          WHERE ${itemConditions.join('\n            AND ')}
        )`,
        itemParams,
      );
    }

    return qb;
  }

  private applyInvoiceSummaryItemFilters(
    qb: ReturnType<
      ReturnType<DataSource['getRepository']>['createQueryBuilder']
    >,
    businessId: string,
    filters: InvoiceSummaryFilters,
  ) {
    qb.where('invoice.businessId = :businessId', { businessId })
      .andWhere('invoice.deletedAt IS NULL')
      .andWhere('item.deletedAt IS NULL');

    if (filters.startDate) {
      qb.andWhere('invoice.invoiceDate >= :startDate', {
        startDate: filters.startDate,
      });
    }
    if (filters.endDate) {
      qb.andWhere('invoice.invoiceDate <= :endDate', {
        endDate: filters.endDate,
      });
    }
    if (filters.partyId) {
      qb.andWhere('party.id = :partyId', { partyId: filters.partyId });
    }
    if (filters.cityId) {
      qb.andWhere('party.cityId = :cityId', { cityId: filters.cityId });
    }
    if (filters.brandId) {
      qb.andWhere('product.brandId = :brandId', { brandId: filters.brandId });
    }
    if (filters.productId) {
      qb.andWhere('item.productId = :productId', {
        productId: filters.productId,
      });
    }

    return qb;
  }

  private createInvoiceSummaryItemQb(
    tenantDb: DataSource,
    kind: InvoiceSummaryKind,
    partyRelation: string,
  ) {
    const ItemEntity = kind === 'SALE' ? SaleInvoiceItem : PurchaseInvoiceItem;
    const invoiceRelation = kind === 'SALE' ? 'saleInvoice' : 'purchaseInvoice';

    return tenantDb
      .getRepository(ItemEntity)
      .createQueryBuilder('item')
      .innerJoin(`item.${invoiceRelation}`, 'invoice')
      .innerJoin(`invoice.${partyRelation}`, 'party')
      .innerJoin('item.product', 'product')
      .leftJoin('product.brand', 'brand');
  }

  private brandDisplayName(brandId: string | null, brandName: string | null) {
    if (!brandId) {
      return 'Unbranded';
    }
    return brandName?.trim() || 'Unknown';
  }

  private addInvoiceSummaryAggregates(
    qb: ReturnType<
      ReturnType<DataSource['getRepository']>['createQueryBuilder']
    >,
    alias: string,
  ) {
    return qb
      .select('COUNT(*)', 'invoiceCount')
      .addSelect(`COALESCE(SUM(${alias}.totalAmount), 0)`, 'totalAmount')
      .addSelect(`COALESCE(SUM(${alias}.totalTaxAmount), 0)`, 'totalTaxAmount')
      .addSelect(
        `COALESCE(SUM(${alias}.totalDiscountAmount), 0)`,
        'totalDiscountAmount',
      );
  }

  private async assertSummaryParty(
    tenantDb: DataSource,
    businessId: string,
    partyId: string,
    allowedTypes: PartyType[],
  ): Promise<Party> {
    const party = await tenantDb.getRepository(Party).findOne({
      where: {
        id: partyId,
        businessId,
        deletedAt: IsNull(),
      },
    });

    if (!party) {
      throw new BadRequestException('Party not found');
    }

    if (!allowedTypes.includes(party.type)) {
      throw new BadRequestException('Party type is not valid for this report');
    }

    return party;
  }

  private async buildInvoiceSummaryReport(
    tenantDb: DataSource,
    businessId: string,
    kind: InvoiceSummaryKind,
    options: InvoiceSummaryReportOptions,
    actorUserId: string,
    activityAction: string,
    activityDescription: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const { startDate, endDate } = this.parseDateRange(
      options.startDate,
      options.endDate,
    );
    const partyId = options.partyId?.trim() || undefined;
    const cityId = options.cityId?.trim() || undefined;
    const brandId = options.brandId?.trim() || undefined;
    const productId =
      kind === 'SALE' ? options.productId?.trim() || undefined : undefined;
    const itemScoped = Boolean(brandId || productId);
    const partyRelation = kind === 'SALE' ? 'customer' : 'vendor';
    const allowedPartyTypes =
      kind === 'SALE'
        ? [PartyType.CUSTOMER, PartyType.BOTH]
        : [PartyType.VENDOR, PartyType.BOTH];

    if (partyId) {
      await this.assertSummaryParty(
        tenantDb,
        scopedBusinessId,
        partyId,
        allowedPartyTypes,
      );
    }
    if (productId) {
      await this.assertSummaryProduct(tenantDb, scopedBusinessId, productId);
    }

    const filters: InvoiceSummaryFilters = {
      startDate,
      endDate,
      partyId,
      cityId,
      brandId,
      productId,
    };
    const Entity = kind === 'SALE' ? SaleInvoice : PurchaseInvoice;

    const baseQb = () =>
      tenantDb
        .getRepository(Entity)
        .createQueryBuilder('invoice')
        .innerJoin(`invoice.${partyRelation}`, 'party');

    const itemBaseQb = () =>
      this.createInvoiceSummaryItemQb(tenantDb, kind, partyRelation);

    const totalsRow = itemScoped
      ? await this.applyInvoiceSummaryItemFilters(
          itemBaseQb()
            .select('COUNT(DISTINCT invoice.id)', 'invoiceCount')
            .addSelect('COALESCE(SUM(item.totalAmount), 0)', 'totalAmount')
            .addSelect('COALESCE(SUM(item.taxAmount), 0)', 'totalTaxAmount')
            .addSelect(
              'COALESCE(SUM(item.discountAmount), 0)',
              'totalDiscountAmount',
            ),
          scopedBusinessId,
          filters,
        ).getRawOne<InvoiceSummaryAggregateRow>()
      : await this.applyInvoiceSummaryFilters(
          this.addInvoiceSummaryAggregates(baseQb(), 'invoice'),
          'invoice',
          'party',
          scopedBusinessId,
          filters,
          kind,
        ).getRawOne<InvoiceSummaryAggregateRow>();

    const partyRows = itemScoped
      ? await this.applyInvoiceSummaryItemFilters(
          itemBaseQb()
            .select('party.id', 'partyId')
            .addSelect('party.code', 'partyCode')
            .addSelect('party.name', 'partyName')
            .addSelect('party.cityId', 'cityId')
            .addSelect('COUNT(DISTINCT invoice.id)', 'invoiceCount')
            .addSelect('COALESCE(SUM(item.totalAmount), 0)', 'totalAmount')
            .addSelect('COALESCE(SUM(item.taxAmount), 0)', 'totalTaxAmount')
            .addSelect(
              'COALESCE(SUM(item.discountAmount), 0)',
              'totalDiscountAmount',
            ),
          scopedBusinessId,
          filters,
        )
          .groupBy('party.id')
          .addGroupBy('party.code')
          .addGroupBy('party.name')
          .addGroupBy('party.cityId')
          .orderBy('COALESCE(SUM(item.totalAmount), 0)', 'DESC')
          .getRawMany<InvoiceSummaryPartyRow>()
      : await this.applyInvoiceSummaryFilters(
          baseQb()
            .select('party.id', 'partyId')
            .addSelect('party.code', 'partyCode')
            .addSelect('party.name', 'partyName')
            .addSelect('party.cityId', 'cityId')
            .addSelect('COUNT(*)', 'invoiceCount')
            .addSelect('COALESCE(SUM(invoice.totalAmount), 0)', 'totalAmount')
            .addSelect(
              'COALESCE(SUM(invoice.totalTaxAmount), 0)',
              'totalTaxAmount',
            )
            .addSelect(
              'COALESCE(SUM(invoice.totalDiscountAmount), 0)',
              'totalDiscountAmount',
            ),
          'invoice',
          'party',
          scopedBusinessId,
          filters,
          kind,
        )
          .groupBy('party.id')
          .addGroupBy('party.code')
          .addGroupBy('party.name')
          .addGroupBy('party.cityId')
          .orderBy('COALESCE(SUM(invoice.totalAmount), 0)', 'DESC')
          .getRawMany<InvoiceSummaryPartyRow>();

    const cityRows = itemScoped
      ? await this.applyInvoiceSummaryItemFilters(
          itemBaseQb()
            .select('party.cityId', 'cityId')
            .addSelect('COUNT(DISTINCT invoice.id)', 'invoiceCount')
            .addSelect('COALESCE(SUM(item.totalAmount), 0)', 'totalAmount')
            .addSelect('COALESCE(SUM(item.taxAmount), 0)', 'totalTaxAmount')
            .addSelect(
              'COALESCE(SUM(item.discountAmount), 0)',
              'totalDiscountAmount',
            ),
          scopedBusinessId,
          filters,
        )
          .groupBy('party.cityId')
          .orderBy('COALESCE(SUM(item.totalAmount), 0)', 'DESC')
          .getRawMany<InvoiceSummaryCityRow>()
      : await this.applyInvoiceSummaryFilters(
          baseQb()
            .select('party.cityId', 'cityId')
            .addSelect('COUNT(*)', 'invoiceCount')
            .addSelect('COALESCE(SUM(invoice.totalAmount), 0)', 'totalAmount')
            .addSelect(
              'COALESCE(SUM(invoice.totalTaxAmount), 0)',
              'totalTaxAmount',
            )
            .addSelect(
              'COALESCE(SUM(invoice.totalDiscountAmount), 0)',
              'totalDiscountAmount',
            ),
          'invoice',
          'party',
          scopedBusinessId,
          filters,
          kind,
        )
          .groupBy('party.cityId')
          .orderBy('COALESCE(SUM(invoice.totalAmount), 0)', 'DESC')
          .getRawMany<InvoiceSummaryCityRow>();

    const brandRows = await this.applyInvoiceSummaryItemFilters(
      itemBaseQb()
        .select('product.brandId', 'brandId')
        .addSelect('brand.name', 'brandName')
        .addSelect('COUNT(DISTINCT invoice.id)', 'invoiceCount')
        .addSelect('COALESCE(SUM(item.totalAmount), 0)', 'totalAmount')
        .addSelect('COALESCE(SUM(item.taxAmount), 0)', 'totalTaxAmount')
        .addSelect(
          'COALESCE(SUM(item.discountAmount), 0)',
          'totalDiscountAmount',
        ),
      scopedBusinessId,
      filters,
    )
      .groupBy('product.brandId')
      .addGroupBy('brand.name')
      .orderBy('COALESCE(SUM(item.totalAmount), 0)', 'DESC')
      .getRawMany<InvoiceSummaryBrandRow>();

    const cityNames = await this.resolveCityNameMap([
      ...partyRows.map((row) => row.cityId),
      ...cityRows.map((row) => row.cityId),
    ]);

    const loadedReturnLines =
      kind === 'SALE'
        ? await loadApprovedSaleReturnLines(tenantDb, scopedBusinessId, {
            startDate: startDate ?? undefined,
            endDate: endDate ?? undefined,
            partyId,
            cityId,
            brandId,
          })
        : await loadApprovedPurchaseReturnLines(tenantDb, scopedBusinessId, {
            startDate: startDate ?? undefined,
            endDate: endDate ?? undefined,
            partyId,
            cityId,
            brandId,
          });
    const returnLines = productId
      ? loadedReturnLines.filter((line) => line.productId === productId)
      : loadedReturnLines;

    const partyWiseAll = partyRows.map((row) => ({
      partyId: row.partyId,
      partyCode: row.partyCode,
      partyName: row.partyName,
      cityId: row.cityId,
      cityName: this.cityDisplayName(row.cityId, cityNames),
      ...this.mapAggregateTotals(
        this.subtractReturnTotalsFromAggregate(
          row,
          returnLines.filter((line) => line.partyId === row.partyId),
        ),
      ),
    }));

    const cityWiseAll = cityRows.map((row) => ({
      cityId: row.cityId,
      cityName: this.cityDisplayName(row.cityId, cityNames),
      ...this.mapAggregateTotals(
        this.subtractReturnTotalsFromAggregate(
          row,
          returnLines.filter(
            (line) => (line.cityId ?? null) === (row.cityId ?? null),
          ),
        ),
      ),
    }));

    const brandWiseAll = brandRows.map((row) => ({
      brandId: row.brandId,
      brandName: this.brandDisplayName(row.brandId, row.brandName),
      ...this.mapAggregateTotals(
        this.subtractReturnTotalsFromAggregate(
          row,
          returnLines.filter(
            (line) => (line.brandId ?? null) === (row.brandId ?? null),
          ),
        ),
      ),
    }));

    const totals = this.mapAggregateTotals(
      this.subtractReturnTotalsFromAggregate(totalsRow, returnLines),
    );

    const itemWiseBundle =
      kind === 'SALE'
        ? await this.buildSalesItemWise(
            tenantDb,
            scopedBusinessId,
            filters,
            returnLines,
          )
        : { itemWise: [], saleHistory: [] };

    const partyPage = this.applyListPagination(partyWiseAll, options);
    const cityPage = this.applyListPagination(cityWiseAll, options);
    const brandPage = this.applyListPagination(brandWiseAll, options);
    const itemPage = this.applyListPagination(itemWiseBundle.itemWise, options);
    const historyPage = this.applyListPagination(
      productId ? itemWiseBundle.saleHistory : [],
      options,
    );
    const listTotal = Math.max(
      partyPage.meta.total,
      cityPage.meta.total,
      brandPage.meta.total,
      itemPage.meta.total,
      historyPage.meta.total,
    );
    const listLimit = Number(partyPage.meta.limit ?? options.limit ?? listTotal) || 1;

    const scope = productId
      ? 'PRODUCT'
      : partyId
        ? 'PARTY'
        : brandId
          ? 'BRAND'
          : cityId
            ? 'CITY'
            : 'ALL';

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: activityAction,
      description: activityDescription,
      metadata: {
        startDate: options.startDate ?? null,
        endDate: options.endDate ?? null,
        partyId: partyId ?? null,
        cityId: cityId ?? null,
        brandId: brandId ?? null,
        productId: productId ?? null,
        totals,
      },
    });

    return {
      totals,
      period: {
        startDate: options.startDate ?? null,
        endDate: options.endDate ?? null,
      },
      filters: {
        partyId: partyId ?? null,
        cityId: cityId ?? null,
        brandId: brandId ?? null,
        productId: productId ?? null,
        scope,
      },
      partyWise: partyPage.items,
      cityWise: cityPage.items,
      brandWise: brandPage.items,
      itemWise: itemPage.items,
      itemSaleHistory: historyPage.items,
      meta: {
        partyCount: partyPage.meta.total,
        cityCount: cityPage.meta.total,
        brandCount: brandPage.meta.total,
        itemCount: itemPage.meta.total,
        saleHistoryCount: historyPage.meta.total,
        page: partyPage.meta.page,
        limit: partyPage.meta.limit,
        total: listTotal,
        lastPage: Math.max(1, Math.ceil(listTotal / listLimit) || 1),
      },
    };
  }

  private async assertSummaryProduct(
    tenantDb: DataSource,
    businessId: string,
    productId: string,
  ): Promise<Product> {
    const product = await tenantDb.getRepository(Product).findOne({
      where: {
        id: productId,
        businessId,
        isDelete: false,
      },
    });

    if (!product) {
      throw new BadRequestException('Product not found');
    }

    return product;
  }

  private async buildSalesItemWise(
    tenantDb: DataSource,
    businessId: string,
    filters: InvoiceSummaryFilters,
    returnLines: MatchedReturnLine[],
  ): Promise<{
    itemWise: InvoiceSummaryItemWiseRow[];
    saleHistory: InvoiceSummarySaleHistoryRow[];
  }> {
    const saleLines = await this.applyInvoiceSummaryItemFilters(
      this.createInvoiceSummaryItemQb(tenantDb, 'SALE', 'customer')
        .leftJoin('item.uom', 'uom')
        .select('item.id', 'id')
        .addSelect('invoice.invoiceNumber', 'invoiceNumber')
        .addSelect('invoice.invoiceDate', 'invoiceDate')
        .addSelect('invoice.saleOrderId', 'saleOrderId')
        .addSelect('party.name', 'partyName')
        .addSelect('product.id', 'productId')
        .addSelect('product.skuCode', 'productCode')
        .addSelect('product.name', 'productName')
        .addSelect('item.uomId', 'uomId')
        .addSelect('uom.name', 'uomName')
        .addSelect('item.productFlavourId', 'productFlavourId')
        .addSelect('item.quantity', 'quantity')
        .addSelect('item.saleUnitPrice', 'saleUnitPrice')
        .addSelect('item.totalAmount', 'totalAmount'),
      businessId,
      filters,
    )
      .andWhere('item.productId IS NOT NULL')
      .andWhere('(item.itemType IS NULL OR item.itemType = :itemType)', {
        itemType: SaleItemType.PRODUCT,
      })
      .orderBy('invoice.invoiceDate', 'DESC')
      .addOrderBy('invoice.createdAt', 'DESC')
      .getRawMany<SalesItemLineRow>();

    const saleOrderIds = [
      ...new Set(
        saleLines
          .map((line) => line.saleOrderId)
          .filter((saleOrderId): saleOrderId is string => Boolean(saleOrderId)),
      ),
    ];
    const orderItems = saleOrderIds.length
      ? await tenantDb.getRepository(SaleOrderItem).find({
          where: { saleOrderId: In(saleOrderIds) },
        })
      : [];

    const costByOrderLine = new Map<string, CostSnapshot>();
    for (const item of orderItems) {
      if (!item.productId || !item.uomId) {
        continue;
      }
      const key = `${item.saleOrderId}:${this.saleLineKey(
        item.productId,
        item.uomId,
        item.productFlavourId,
      )}`;
      const existing = costByOrderLine.get(key) ?? {
        purchaseUnitPrice: 0,
        quantity: 0,
      };
      const quantity = Number(item.quantity ?? 0);
      const previousCost = existing.purchaseUnitPrice * existing.quantity;
      const nextCost = Number(item.purchaseUnitPrice ?? 0) * quantity;
      const nextQuantity = existing.quantity + quantity;
      costByOrderLine.set(key, {
        purchaseUnitPrice:
          nextQuantity > 0
            ? this.roundAmount((previousCost + nextCost) / nextQuantity)
            : 0,
        quantity: nextQuantity,
      });
    }

    const itemBuckets = new Map<
      string,
      InvoiceSummaryItemWiseRow & {
        rateWeight: number;
        rateTotal: number;
      }
    >();
    const saleHistory: InvoiceSummarySaleHistoryRow[] = [];

    for (const line of saleLines) {
      const quantity = Number(line.quantity ?? 0);
      const rate = this.roundAmount(Number(line.saleUnitPrice ?? 0));
      const amount = this.roundAmount(Number(line.totalAmount ?? 0));
      const costSnapshot = costByOrderLine.get(
        `${line.saleOrderId}:${this.saleLineKey(
          line.productId,
          line.uomId ?? '',
          line.productFlavourId,
        )}`,
      );
      const purchaseAmount = this.roundAmount(
        (costSnapshot?.purchaseUnitPrice ?? 0) * quantity,
      );
      const saleDate = this.formatReportDateOnly(line.invoiceDate);
      const bucketKey = `${line.productId}:${line.uomId ?? ''}`;
      const existing = itemBuckets.get(bucketKey) ?? {
        productId: line.productId,
        productCode: line.productCode?.trim() || '-',
        productName: line.productName?.trim() || '-',
        uomId: line.uomId,
        uomName: line.uomName?.trim() || null,
        quantity: 0,
        totalAmount: 0,
        minRate: rate,
        maxRate: rate,
        avgRate: 0,
        purchaseAmount: 0,
        saleCount: 0,
        lastSaleDate: saleDate,
        rateWeight: 0,
        rateTotal: 0,
      };

      existing.quantity += quantity;
      existing.totalAmount = this.roundAmount(existing.totalAmount + amount);
      existing.minRate = Math.min(existing.minRate, rate);
      existing.maxRate = Math.max(existing.maxRate, rate);
      existing.purchaseAmount = this.roundAmount(
        existing.purchaseAmount + purchaseAmount,
      );
      existing.saleCount += 1;
      existing.rateWeight += quantity;
      existing.rateTotal += rate * quantity;
      if (
        saleDate &&
        (!existing.lastSaleDate || saleDate > existing.lastSaleDate)
      ) {
        existing.lastSaleDate = saleDate;
      }
      itemBuckets.set(bucketKey, existing);

      saleHistory.push({
        id: line.id,
        saleDate,
        invoiceNumber: line.invoiceNumber,
        partyName: line.partyName,
        productId: line.productId,
        productCode: line.productCode?.trim() || '-',
        productName: line.productName?.trim() || '-',
        quantity,
        uomName: line.uomName?.trim() || null,
        rate,
        totalAmount: amount,
        purchaseAmount,
      });
    }

    for (const line of returnLines) {
      const bucketKey = `${line.productId}:${line.uomId ?? ''}`;
      const existing = itemBuckets.get(bucketKey);
      if (!existing) {
        continue;
      }
      existing.quantity -= Number(line.quantity ?? 0);
      existing.totalAmount = this.roundAmount(
        existing.totalAmount - Number(line.grossAmount ?? 0),
      );
      existing.purchaseAmount = this.roundAmount(
        existing.purchaseAmount - Number(line.costAmount ?? 0),
      );
    }

    const itemWise = [...itemBuckets.values()]
      .map((row) => ({
        productId: row.productId,
        productCode: row.productCode,
        productName: row.productName,
        uomId: row.uomId,
        uomName: row.uomName,
        quantity: this.roundQty(row.quantity),
        totalAmount: this.roundAmount(row.totalAmount),
        minRate: this.roundAmount(row.minRate),
        maxRate: this.roundAmount(row.maxRate),
        avgRate:
          row.rateWeight > 0
            ? this.roundAmount(row.rateTotal / row.rateWeight)
            : 0,
        purchaseAmount: this.roundAmount(row.purchaseAmount),
        saleCount: row.saleCount,
        lastSaleDate: row.lastSaleDate,
      }))
      .filter((row) => row.quantity !== 0 || row.totalAmount !== 0)
      .sort((left, right) => right.totalAmount - left.totalAmount);

    return { itemWise, saleHistory };
  }

  private roundQty(value: number): number {
    return Math.round(value * 1000) / 1000;
  }

  private formatReportDateOnly(
    value: Date | string | null | undefined,
  ): string | null {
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

  private profitGroupKey(
    productId: string,
    uomId: string,
    productFlavourId?: string | null,
  ): string {
    return this.saleLineKey(productId, uomId, productFlavourId);
  }

  private buildCostSnapshots(invoice: SaleInvoice): Map<string, CostSnapshot> {
    const snapshots = new Map<string, CostSnapshot>();
    const orderItems = invoice.saleOrder?.items ?? [];

    for (const item of orderItems) {
      const key = this.saleLineKey(
        item.productId,
        item.uomId,
        item.productFlavourId,
      );
      const existing = snapshots.get(key) ?? {
        purchaseUnitPrice: 0,
        quantity: 0,
      };
      const quantity = Number(item.quantity ?? 0);
      const previousCost = existing.purchaseUnitPrice * existing.quantity;
      const nextCost = Number(item.purchaseUnitPrice ?? 0) * quantity;
      const nextQuantity = existing.quantity + quantity;

      snapshots.set(key, {
        purchaseUnitPrice:
          nextQuantity > 0
            ? this.roundAmount((previousCost + nextCost) / nextQuantity)
            : 0,
        quantity: nextQuantity,
      });
    }

    return snapshots;
  }

  private applyListPagination<T>(
    items: T[],
    options?: PaginationOptions,
  ): { items: T[]; meta: { total: number; page?: number; limit?: number } } {
    if (options?.page == null && options?.limit == null) {
      return { items, meta: { total: items.length } };
    }
    const paginated = paginateItems(items, options.page, options.limit);
    return { items: paginated.items, meta: paginated.meta };
  }

  async getCashAndBankBalances(
    tenantDb: DataSource,
    businessId: string | undefined,
    actorUserId: string,
    options?: ReportListOptions,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const accounts = await tenantDb.getRepository(ChartOfAccount).find({
      where: {
        businessId: scopedBusinessId,
        accountKind: ChartOfAccountKind.BUSINESS,
        parentCode: In([COA_PARENT_CODES.CASH, COA_PARENT_CODES.BANK]),
        isPostable: true,
        deletedAt: IsNull(),
      },
      order: { parentCode: 'ASC', code: 'ASC' },
    });

    const accountIds = accounts.map((account) => account.id);
    const [latestBalances, openingBalances] = await Promise.all([
      this.getLatestBalanceMap(tenantDb, scopedBusinessId, accountIds),
      this.getOpeningBalanceMap(tenantDb, scopedBusinessId, accounts),
    ]);

    const allData = accounts.map((account) => ({
      accId: account.id,
      accountName: account.name,
      accountCode: account.code,
      accountType: this.accountTypeFromParentCode(account.parentCode),
      openingBalance: openingBalances.get(account.id) ?? 0,
      currentBalance: latestBalances.get(account.id) ?? 0,
    }));

    const totals = allData.reduce(
      (sum, account) => {
        if (account.accountType === 'CASH') {
          sum.cash = this.roundAmount(sum.cash + account.currentBalance);
        } else {
          sum.bank = this.roundAmount(sum.bank + account.currentBalance);
        }
        return sum;
      },
      { cash: 0, bank: 0 },
    );

    const { items: data, meta } = this.applyListPagination(allData, options);

    if (options?.recordActivity !== false) {
      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: actorUserId,
        businessId: scopedBusinessId,
        action: 'CASH_BANK_BALANCE_REPORT_VIEWED',
        description: 'Cash and bank balance report viewed',
        metadata: { count: meta.total, totals },
      });
    }

    return {
      data,
      totals,
      meta,
    };
  }

  async getCustomerBalances(
    tenantDb: DataSource,
    businessId: string | undefined,
    actorUserId: string,
    options?: ReportListOptions,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const cityId =
      options?.cityId != null && String(options.cityId).trim() !== ''
        ? String(options.cityId).trim()
        : undefined;
    const parties = await tenantDb.getRepository(Party).find({
      where: {
        businessId: scopedBusinessId,
        type: In([PartyType.CUSTOMER, PartyType.BOTH]),
        deletedAt: IsNull(),
        ...(cityId ? { cityId } : {}),
      },
      relations: { receivableAccount: true },
      order: { name: 'ASC' },
    });

    const accounts = parties
      .map((party) => party.receivableAccount)
      .filter((account): account is ChartOfAccount => Boolean(account));
    const accountIds = accounts.map((account) => account.id);
    const [latestBalances, openingBalances] = await Promise.all([
      this.getLatestBalanceMap(tenantDb, scopedBusinessId, accountIds),
      this.getOpeningBalanceMap(tenantDb, scopedBusinessId, accounts),
    ]);

    const allData = parties.map((party) =>
      this.mapPartyBalance(
        party,
        party.receivableAccount,
        party.receivableAccountId
          ? openingBalances.get(party.receivableAccountId) ?? 0
          : 0,
        party.receivableAccountId
          ? latestBalances.get(party.receivableAccountId) ?? 0
          : 0,
        'CUSTOMER',
      ),
    );

    const totals = {
      currentBalance: this.roundAmount(
        allData.reduce((sum, party) => sum + party.currentBalance, 0),
      ),
    };

    const { items: pagedData, meta } = this.applyListPagination(allData, options);
    const data = pagedData.map((row, index) => ({
      ...row,
      serial: (meta.page != null && meta.limit != null)
        ? (meta.page - 1) * meta.limit + index + 1
        : index + 1,
    }));

    if (options?.recordActivity !== false) {
      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: actorUserId,
        businessId: scopedBusinessId,
        action: 'CUSTOMER_BALANCE_REPORT_VIEWED',
        description: 'Customer balance report viewed',
        metadata: { count: meta.total },
      });
    }

    return {
      data,
      totals,
      meta,
    };
  }

  async getEmployeeBalances(
    tenantDb: DataSource,
    businessId: string | undefined,
    actorUserId: string,
    options?: ReportListOptions,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const employees = await tenantDb.getRepository(Employee).find({
      where: {
        businessId: scopedBusinessId,
        deletedAt: IsNull(),
      },
      relations: {
        salaryAccount: true,
        department: true,
        designation: true,
      },
      order: { fullName: 'ASC' },
    });

    const accounts = employees
      .map((employee) => employee.salaryAccount)
      .filter((account): account is ChartOfAccount => Boolean(account));
    const accountIds = accounts.map((account) => account.id);
    const [latestBalances, openingBalances] = await Promise.all([
      this.getLatestBalanceMap(tenantDb, scopedBusinessId, accountIds),
      this.getOpeningBalanceMap(tenantDb, scopedBusinessId, accounts),
    ]);

    const allData = employees.map((employee) =>
      this.mapEmployeeBalance(
        employee,
        employee.salaryAccount,
        employee.salaryAccountId
          ? openingBalances.get(employee.salaryAccountId) ?? 0
          : 0,
        employee.salaryAccountId
          ? latestBalances.get(employee.salaryAccountId) ?? 0
          : 0,
      ),
    );

    const totals = {
      currentBalance: this.roundAmount(
        allData.reduce((sum, employee) => sum + employee.currentBalance, 0),
      ),
    };

    const { items: data, meta } = this.applyListPagination(allData, options);

    if (options?.recordActivity !== false) {
      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: actorUserId,
        businessId: scopedBusinessId,
        action: 'EMPLOYEE_BALANCE_REPORT_VIEWED',
        description: 'Employee balance report viewed',
        metadata: { count: meta.total },
      });
    }

    return {
      data,
      totals,
      meta,
    };
  }

  async getVendorBalances(
    tenantDb: DataSource,
    businessId: string | undefined,
    actorUserId: string,
    options?: ReportListOptions,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const parties = await tenantDb.getRepository(Party).find({
      where: {
        businessId: scopedBusinessId,
        type: In([PartyType.VENDOR, PartyType.BOTH]),
        deletedAt: IsNull(),
      },
      relations: { payableAccount: true },
      order: { name: 'ASC' },
    });

    const accounts = parties
      .map((party) => party.payableAccount)
      .filter((account): account is ChartOfAccount => Boolean(account));
    const accountIds = accounts.map((account) => account.id);
    const [latestBalances, openingBalances] = await Promise.all([
      this.getLatestBalanceMap(tenantDb, scopedBusinessId, accountIds),
      this.getOpeningBalanceMap(tenantDb, scopedBusinessId, accounts),
    ]);

    const allData = parties.map((party) =>
      this.mapPartyBalance(
        party,
        party.payableAccount,
        party.payableAccountId
          ? openingBalances.get(party.payableAccountId) ?? 0
          : 0,
        party.payableAccountId
          ? latestBalances.get(party.payableAccountId) ?? 0
          : 0,
        'VENDOR',
      ),
    );

    const totals = {
      currentBalance: this.roundAmount(
        allData.reduce((sum, party) => sum + party.currentBalance, 0),
      ),
    };

    const { items: pagedData, meta } = this.applyListPagination(allData, options);
    const data = pagedData.map((row, index) => ({
      ...row,
      serial: (meta.page != null && meta.limit != null)
        ? (meta.page - 1) * meta.limit + index + 1
        : index + 1,
    }));

    if (options?.recordActivity !== false) {
      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: actorUserId,
        businessId: scopedBusinessId,
        action: 'VENDOR_BALANCE_REPORT_VIEWED',
        description: 'Vendor balance report viewed',
        metadata: { count: meta.total },
      });
    }

    return {
      data,
      totals,
      meta,
    };
  }

  async getProfitReport(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: ProfitReportOptions,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const viewType = options.type ?? ReportProfitViewType.PRODUCT;
    const { startDate, endDate } = this.parseDateRange(
      options.startDate,
      options.endDate,
    );

    const qb = tenantDb
      .getRepository(SaleInvoice)
      .createQueryBuilder('invoice')
      .leftJoinAndSelect('invoice.items', 'items')
      .leftJoinAndSelect('invoice.customer', 'customer')
      .leftJoinAndSelect('items.product', 'product')
      .leftJoinAndSelect('items.productFlavour', 'productFlavour')
      .leftJoinAndSelect('productFlavour.flavour', 'flavour')
      .leftJoinAndSelect('items.uom', 'uom')
      .leftJoinAndSelect('invoice.saleOrder', 'saleOrder')
      .leftJoinAndSelect('saleOrder.items', 'saleOrderItems')
      .where('invoice.businessId = :businessId', {
        businessId: scopedBusinessId,
      })
      .andWhere('invoice.deletedAt IS NULL')
      .andWhere('items.deletedAt IS NULL');

    if (startDate) {
      qb.andWhere('invoice.invoiceDate >= :startDate', { startDate });
    }
    if (endDate) {
      qb.andWhere('invoice.invoiceDate <= :endDate', { endDate });
    }

    const invoices = await qb
      .orderBy('invoice.invoiceDate', 'ASC')
      .addOrderBy('invoice.createdAt', 'ASC')
      .getMany();

    const saleReturnLines = await loadApprovedSaleReturnLines(
      tenantDb,
      scopedBusinessId,
      {
        startDate: startDate ?? undefined,
        endDate: endDate ?? undefined,
      },
    );

    const totals = this.computeOverallProfitTotals(invoices, saleReturnLines);

    const allData =
      viewType === ReportProfitViewType.CUSTOMER
        ? this.buildCustomerProfitRows(invoices, saleReturnLines)
        : this.buildProductProfitRows(invoices, saleReturnLines);

    const { items: data, meta } = this.applyListPagination(
      [...allData],
      options,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'PROFIT_REPORT_VIEWED',
      description: 'Profit report viewed',
      metadata: {
        type: viewType,
        startDate: options.startDate ?? null,
        endDate: options.endDate ?? null,
        count: meta.total,
        totals,
      },
    });

    return {
      type: viewType,
      totals,
      period: {
        startDate: options.startDate ?? null,
        endDate: options.endDate ?? null,
      },
      data,
      meta,
    };
  }

  private computeOverallProfitTotals(
    invoices: SaleInvoice[],
    saleReturnLines: MatchedReturnLine[] = [],
  ) {
    let totalSale = 0;
    let totalCost = 0;

    for (const invoice of invoices) {
      const costSnapshots = this.buildCostSnapshots(invoice);

      for (const item of invoice.items ?? []) {
        const costSnapshot = costSnapshots.get(
          this.saleLineKey(item.productId, item.uomId, item.productFlavourId),
        );
        const quantity = Number(item.quantity ?? 0);
        totalSale = this.roundAmount(
          totalSale + Number(item.totalAmount ?? 0),
        );
        totalCost = this.roundAmount(
          totalCost + (costSnapshot?.purchaseUnitPrice ?? 0) * quantity,
        );
      }
    }

    for (const line of saleReturnLines) {
      totalSale = this.roundAmount(totalSale - line.grossAmount);
      totalCost = this.roundAmount(totalCost - line.costAmount);
    }

    const profit = this.roundAmount(totalSale - totalCost);

    return {
      totalSale,
      totalCost,
      profit,
    };
  }

  private buildProductProfitRows(
    invoices: SaleInvoice[],
    saleReturnLines: MatchedReturnLine[] = [],
  ) {
    const reportRows = new Map<
      string,
      {
        productId: string;
        productName: string;
        skuCode: string | null;
        productFlavourId: string | null;
        flavourName: string | null;
        uomId: string;
        uomName: string | null;
        totalQuantity: number;
        totalSale: number;
        totalCost: number;
        profit: number;
      }
    >();

    for (const invoice of invoices) {
      const costSnapshots = this.buildCostSnapshots(invoice);

      for (const item of invoice.items ?? []) {
        const costSnapshot = costSnapshots.get(
          this.saleLineKey(item.productId, item.uomId, item.productFlavourId),
        );
        const quantity = Number(item.quantity ?? 0);
        const totalSale = Number(item.totalAmount ?? 0);
        const totalCost = this.roundAmount(
          (costSnapshot?.purchaseUnitPrice ?? 0) * quantity,
        );
        const key = this.profitGroupKey(
          item.productId,
          item.uomId,
          item.productFlavourId,
        );
        const existing = reportRows.get(key);
        const next = existing ?? {
          productId: item.productId,
          productName: item.product?.name ?? '',
          skuCode: item.product?.skuCode ?? null,
          productFlavourId: item.productFlavourId ?? null,
          flavourName: item.productFlavour?.flavour?.name ?? null,
          uomId: item.uomId,
          uomName: item.uom?.name ?? null,
          totalQuantity: 0,
          totalSale: 0,
          totalCost: 0,
          profit: 0,
        };

        next.totalQuantity = this.roundAmount(next.totalQuantity + quantity);
        next.totalSale = this.roundAmount(next.totalSale + totalSale);
        next.totalCost = this.roundAmount(next.totalCost + totalCost);
        next.profit = this.roundAmount(next.totalSale - next.totalCost);
        reportRows.set(key, next);
      }
    }

    for (const line of saleReturnLines) {
      const key = this.profitGroupKey(
        line.productId,
        line.uomId,
        line.productFlavourId,
      );
      const existing = reportRows.get(key);
      const next = existing ?? {
        productId: line.productId,
        productName: line.productName,
        skuCode: line.skuCode,
        productFlavourId: line.productFlavourId,
        flavourName: line.flavourName,
        uomId: line.uomId,
        uomName: line.uomName,
        totalQuantity: 0,
        totalSale: 0,
        totalCost: 0,
        profit: 0,
      };

      next.totalQuantity = this.roundAmount(
        next.totalQuantity - line.quantity,
      );
      next.totalSale = this.roundAmount(next.totalSale - line.grossAmount);
      next.totalCost = this.roundAmount(next.totalCost - line.costAmount);
      next.profit = this.roundAmount(next.totalSale - next.totalCost);
      reportRows.set(key, next);
    }

    return [...reportRows.values()]
      .filter(
        (row) =>
          row.totalSale !== 0 || row.totalCost !== 0 || row.totalQuantity !== 0,
      )
      .map((row) => ({
        ...row,
        profitPercentage:
          row.totalSale > 0
            ? this.roundAmount((row.profit / row.totalSale) * 100)
            : 0,
      }))
      .sort((left, right) => right.profit - left.profit);
  }

  private buildCustomerProfitRows(
    invoices: SaleInvoice[],
    saleReturnLines: MatchedReturnLine[] = [],
  ) {
    const reportRows = new Map<
      string,
      {
        customerId: string;
        customerName: string;
        customerCode: string;
        totalSale: number;
        totalCost: number;
        profit: number;
      }
    >();

    for (const invoice of invoices) {
      const costSnapshots = this.buildCostSnapshots(invoice);
      let invoiceSale = 0;
      let invoiceCost = 0;

      for (const item of invoice.items ?? []) {
        const costSnapshot = costSnapshots.get(
          this.saleLineKey(item.productId, item.uomId, item.productFlavourId),
        );
        const quantity = Number(item.quantity ?? 0);
        invoiceSale = this.roundAmount(
          invoiceSale + Number(item.totalAmount ?? 0),
        );
        invoiceCost = this.roundAmount(
          invoiceCost + (costSnapshot?.purchaseUnitPrice ?? 0) * quantity,
        );
      }

      const customerId = invoice.customerId;
      const existing = reportRows.get(customerId);
      const next = existing ?? {
        customerId,
        customerName: invoice.customer?.name ?? '',
        customerCode: invoice.customer?.code ?? '',
        totalSale: 0,
        totalCost: 0,
        profit: 0,
      };

      next.totalSale = this.roundAmount(next.totalSale + invoiceSale);
      next.totalCost = this.roundAmount(next.totalCost + invoiceCost);
      next.profit = this.roundAmount(next.totalSale - next.totalCost);
      reportRows.set(customerId, next);
    }

    for (const line of saleReturnLines) {
      if (!line.partyId) {
        continue;
      }
      const existing = reportRows.get(line.partyId);
      const next = existing ?? {
        customerId: line.partyId,
        customerName: '',
        customerCode: '',
        totalSale: 0,
        totalCost: 0,
        profit: 0,
      };

      next.totalSale = this.roundAmount(next.totalSale - line.grossAmount);
      next.totalCost = this.roundAmount(next.totalCost - line.costAmount);
      next.profit = this.roundAmount(next.totalSale - next.totalCost);
      reportRows.set(line.partyId, next);
    }

    return [...reportRows.values()]
      .filter((row) => row.totalSale !== 0 || row.totalCost !== 0)
      .map((row) => ({
        ...row,
        profitPercentage:
          row.totalSale > 0
            ? this.roundAmount((row.profit / row.totalSale) * 100)
            : 0,
      }))
      .sort((left, right) => right.profit - left.profit);
  }

  async getSalesSummaryReport(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: InvoiceSummaryReportOptions,
    actorUserId: string,
  ) {
    return this.buildInvoiceSummaryReport(
      tenantDb,
      businessId,
      'SALE',
      options,
      actorUserId,
      'SALES_SUMMARY_REPORT_VIEWED',
      'Sales summary report viewed',
    );
  }

  async getPurchaseSummaryReport(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: InvoiceSummaryReportOptions,
    actorUserId: string,
  ) {
    return this.buildInvoiceSummaryReport(
      tenantDb,
      businessId,
      'PURCHASE',
      options,
      actorUserId,
      'PURCHASE_SUMMARY_REPORT_VIEWED',
      'Purchase summary report viewed',
    );
  }
}
