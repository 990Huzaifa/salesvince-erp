import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Brackets, DataSource, EntityManager, In, IsNull } from 'typeorm';
import { DocumentTemplateDocumentType } from 'src/master-db/entities/document-template-item.entity';
import { OrderStatus, SaleOrder, SaleOrderItem } from 'src/tenant-db/entities/sale-order.entity';
import { Party, PartyType } from 'src/tenant-db/entities/party.entity';
import {
  DeliveryNote,
  DeliveryNoteStatus,
} from 'src/tenant-db/entities/delivery-note.entity';
import { SaleInvoice } from 'src/tenant-db/entities/sale-invoice.entity';
import { SaleReturn } from 'src/tenant-db/entities/sale-return.entity';
import { SaleReturnVoucher } from 'src/tenant-db/entities/sale-return-voucher.entity';
import {
  Product,
  ProductFlavour,
  ProductPricing,
  Uom,
} from 'src/tenant-db/entities/product.entity';
import { Service } from 'src/tenant-db/entities/service.entity';
import {
  SaleItemType,
  isProductSaleItem,
  isServiceSaleItem,
} from 'src/tenant-db/entities/sale-item-type';
import { CreateSaleOrderDto } from '../../dto/sale-order/create-sale-order.dto';
import { CreateSaleOrderItemDto } from '../../dto/sale-order/create-sale-order-item.dto';
import { UpdateSaleOrderDto } from '../../dto/sale-order/update-sale-order.dto';
import { UpdateSaleOrderItemDto } from '../../dto/sale-order/update-sale-order-item.dto';
import { EditApprovedSaleOrderDto } from '../../dto/sale-order/edit-approved-sale-order.dto';
import { EditApprovedSaleOrderItemDto } from '../../dto/sale-order/edit-approved-sale-order-item.dto';
import { BulkApproveAndSaleSaleOrdersDto } from '../../dto/sale-order/bulk-approve-and-sale-sale-orders.dto';
import {
  SaleOrderJsonImportDto,
  SaleOrderJsonItemDto,
} from '../../dto/sale-order/sale-order-json-export-import.dto';
import {
  JsonExportEntity,
  JsonImportMode,
  SALESVINCE_EXPORT_FORMAT,
} from '../../dto/import-export/json-export-envelope.dto';
import * as XLSX from 'xlsx';
import {
  endOfDay,
  parseDateRange,
  startOfDay,
} from '../report/report-query.helper';
import { ActivityLogService } from '../activity-log.service';
import {
  ListAnalyticsModule,
  ListAnalyticsService,
} from '../list-analytics.service';
import { NotificationService } from '../notification.service';
import { TenantJob, TenantJobService } from '../tenant-job.service';
import { StockService } from '../stock.service';
import { Warehouse } from 'src/tenant-db/entities/warehouse.entity';
import { DeliveryNoteService } from './delivery-note.service';
import { SaleReturnService } from './sale-return.service';
import {
  isExplicitDiscountPercentage,
  resolveDiscountFromAmountOrPercentage,
} from 'src/common/discount/resolve-discount';
import { SaleReturnVoucherService } from '../vouchers/sale-return-voucher.service';
import {
  buildPublicDocumentViewUrl,
  PdfLogoService,
  PdfRendererService,
  safePdfFilenamePart,
} from 'src/common/pdf';
import { Business } from 'src/tenant-db/entities/business.entity';
import {
  AccountTransactionReferenceType,
  Transaction,
} from 'src/tenant-db/entities/transaction.entity';
import { DocumentTemplateRendererService } from '../document-template-renderer.service';
import { getWarrantyPrintFields, normalizeWarranty } from '../../utils/normalize-warranty';

const ORDER_NUMBER_PREFIX = 'SO';

type CustomerBalanceSnapshot = {
  previousBalance: number;
  currentBalance: number;
};

type ResolvedSaleOrderLine = {
  itemType: SaleItemType;
  serviceId: string | null;
  warehouseId: string | null;
  productId: string | null;
  uomId: string | null;
  productFlavourId: string | null;
  quantity: number;
  purchaseUnitPrice: number;
  saleUnitPrice: number;
  discountPercentage: number;
  discountAmount: number;
  totalAmount: number;
  warranty: string | null;
};

type ValidatedSaleOrderLines = {
  pricingByKey: Map<string, ProductPricing>;
  servicesById: Map<string, Service>;
};

type SaleOrderTotals = {
  orderTotal: number;
  deliveryCost: number;
  taxPercentage: number;
  taxAmount: number;
  discountPercentage: number;
  discountAmount: number;
  totalAmount: number;
};

type SaleOrderImportRow = {
  row: number;
  orderNumber: string;
  customerName: string;
  orderDate: string;
};

type SaleOrderItemImportRow = {
  row: number;
  orderNumber: string;
  productTitle: string;
  quantity: number;
  measurementUnit: string;
  purchaseUnitPrice: number;
  saleUnitPrice: number;
  discountPercentage: number;
  warehouseId: string;
};

@Injectable()
export class SaleOrderService {
  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly stockService: StockService,
    private readonly deliveryNoteService: DeliveryNoteService,
    private readonly saleReturnService: SaleReturnService,
    private readonly saleReturnVoucherService: SaleReturnVoucherService,
    private readonly notificationService: NotificationService,
    private readonly tenantJobService: TenantJobService,
    private readonly listAnalyticsService: ListAnalyticsService,
    private readonly pdfRendererService: PdfRendererService,
    private readonly pdfLogoService: PdfLogoService,
    private readonly documentTemplateRendererService: DocumentTemplateRendererService,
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

  private async generateOrderNumber(tenantDb: DataSource): Promise<string> {
    const last = await tenantDb
      .getRepository(SaleOrder)
      .createQueryBuilder('so')
      .where('so.orderNumber LIKE :prefix', {
        prefix: `${ORDER_NUMBER_PREFIX}-%`,
      })
      .orderBy('so.orderNumber', 'DESC')
      .getOne();

    let next = 1;
    if (last) {
      const suffix = last.orderNumber.replace(`${ORDER_NUMBER_PREFIX}-`, '');
      next = (parseInt(suffix, 10) || 0) + 1;
    }

    return `${ORDER_NUMBER_PREFIX}-${String(next).padStart(5, '0')}`;
  }

  private async resolveOrderNumber(
    tenantDb: DataSource,
    orderNumber?: string,
  ): Promise<string> {
    const resolved =
      orderNumber?.trim() || (await this.generateOrderNumber(tenantDb));

    const existing = await tenantDb
      .getRepository(SaleOrder)
      .findOne({ where: { orderNumber: resolved } });

    if (existing) {
      throw new ConflictException(
        'Sale order with this order number already exists',
      );
    }

    return resolved;
  }

  private async assertCustomerForBusiness(
    tenantDb: DataSource,
    businessId: string,
    customerId: string,
  ): Promise<Party> {
    const customer = await tenantDb.getRepository(Party).findOne({
      where: { id: customerId, businessId, deletedAt: IsNull() },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    if (
      customer.type !== PartyType.CUSTOMER &&
      customer.type !== PartyType.BOTH
    ) {
      throw new BadRequestException('Party must be a customer');
    }

    return customer;
  }

  private isDraftLikeStatus(status: OrderStatus): boolean {
    return (
      status === OrderStatus.PENDING || status === OrderStatus.PREBOOKED
    );
  }

  private assertPendingStatus(order: SaleOrder): void {
    if (!this.isDraftLikeStatus(order.orderStatus)) {
      throw new BadRequestException(
        'Only pending or prebooked sale orders can be modified or deleted',
      );
    }
  }

  private assertApprovedStatus(order: SaleOrder): void {
    if (order.orderStatus === OrderStatus.CANCELLED) {
      throw new BadRequestException(
        'Cancelled sale orders cannot be edited',
      );
    }

    if (order.orderStatus !== OrderStatus.APPROVED) {
      throw new BadRequestException(
        'Only approved sale orders can be edited with this endpoint',
      );
    }
  }

  private async assertNoSaleReturnsOnOrder(
    tenantDb: DataSource,
    businessId: string,
    orderId: string,
  ): Promise<void> {
    const count = await tenantDb
      .getRepository(SaleReturn)
      .createQueryBuilder('saleReturn')
      .innerJoin('saleReturn.saleInvoice', 'invoice')
      .innerJoin('invoice.deliveryNote', 'deliveryNote')
      .where('deliveryNote.saleOrderId = :orderId', { orderId })
      .andWhere('invoice.businessId = :businessId', { businessId })
      .getCount();

    if (count > 0) {
      throw new BadRequestException(
        'Cannot edit sale order with existing sale returns',
      );
    }
  }

  private async syncApprovedOrderItems(
    manager: EntityManager,
    orderId: string,
    items: EditApprovedSaleOrderItemDto[],
    existingItems: SaleOrderItem[],
  ): Promise<void> {
    if (items.length !== existingItems.length) {
      throw new BadRequestException(
        'All sale order line items must be included',
      );
    }

    const existingById = new Map(existingItems.map((row) => [row.id, row]));
    const payloadIds = new Set(items.map((item) => item.id));

    for (const existing of existingItems) {
      if (!payloadIds.has(existing.id)) {
        throw new BadRequestException(
          'All sale order line items must be included',
        );
      }
    }

    const itemRepo = manager.getRepository(SaleOrderItem);

    for (const item of items) {
      const existing = existingById.get(item.id);
      if (!existing || existing.saleOrderId !== orderId) {
        throw new NotFoundException(`Sale order item ${item.id} not found`);
      }

      if (item.quantity !== existing.quantity) {
        throw new BadRequestException(
          `Quantity cannot be changed for sale order item ${item.id}`,
        );
      }

      const purchaseUnitPrice = this.roundAmount(item.purchaseUnitPrice);
      const saleUnitPrice = this.roundAmount(
        item.saleUnitPrice != null
          ? Number(item.saleUnitPrice)
          : Number(existing.saleUnitPrice),
      );
      const lineSubtotal = saleUnitPrice * item.quantity;
      // Keep incoming % exact — do not round/ceil/trim before converting to amount.
      const discountPercentage =
        item.discountPercentage != null
          ? Number(item.discountPercentage)
          : Number(existing.discountPercentage);
      const discountAmount =
        item.discountAmount != null && item.discountPercentage == null
          ? this.roundAmount(Number(item.discountAmount))
          : this.roundAmount((lineSubtotal * discountPercentage) / 100);
      const totalAmount = this.roundAmount(lineSubtotal - discountAmount);

      await itemRepo.update(existing.id, {
        purchaseUnitPrice,
        saleUnitPrice,
        discountPercentage,
        discountAmount,
        totalAmount,
        ...(item.warranty !== undefined
          ? { warranty: normalizeWarranty(item.warranty) }
          : {}),
      });
    }
  }

  private defaultSaleUnitPriceFromPricing(
    purchaseUnitPrice: number,
    pricing: ProductPricing,
  ): number {
    return this.roundAmount(
      Number(purchaseUnitPrice) + Number(pricing.saleUnitMarginAmount),
    );
  }

  private resolveLineItem(
    item: CreateSaleOrderItemDto,
    pricing: ProductPricing | null,
    service: Service | null,
  ): ResolvedSaleOrderLine {
    const isService = isServiceSaleItem(item);
    if (isService ? !service : !pricing) {
      throw new BadRequestException('Unable to resolve sale order line');
    }

    // Services have no purchase price; products default from pricing.
    const purchaseUnitPrice = isService
      ? 0
      : Number(item.purchaseUnitPrice ?? pricing!.purchaseUnitPrice);
    const saleUnitPrice = this.roundAmount(
      item.saleUnitPrice != null
        ? Number(item.saleUnitPrice)
        : isService
          ? Number(service!.saleUnitPrice)
          : this.defaultSaleUnitPriceFromPricing(purchaseUnitPrice, pricing!),
    );

    // Keep incoming % exact — do not round/ceil/trim before converting to amount.
    const discountPercentage = Number(item.discountPercentage ?? 0);
    const lineSubtotal = saleUnitPrice * item.quantity;
    const discountAmount = this.roundAmount(
      (lineSubtotal * discountPercentage) / 100,
    );
    const totalAmount = this.roundAmount(lineSubtotal - discountAmount);

    if (isService) {
      return {
        itemType: SaleItemType.SERVICE,
        serviceId: item.serviceId!,
        warehouseId: null,
        productId: null,
        uomId: null,
        productFlavourId: null,
        quantity: item.quantity,
        purchaseUnitPrice: 0,
        saleUnitPrice,
        discountPercentage,
        discountAmount,
        totalAmount,
        warranty: normalizeWarranty(item.warranty),
      };
    }

    return {
      itemType: SaleItemType.PRODUCT,
      serviceId: null,
      warehouseId: item.warehouseId!,
      productId: item.productId!,
      uomId: item.uomId!,
      productFlavourId: item.productFlavourId ?? null,
      quantity: item.quantity,
      purchaseUnitPrice: this.roundAmount(purchaseUnitPrice),
      saleUnitPrice,
      discountPercentage,
      discountAmount,
      totalAmount,
      warranty: normalizeWarranty(item.warranty),
    };
  }

  /**
   * Header discount inputs for edit:
   * - DTO only % → use % (explicit / legacy resolve)
   * - DTO only amount → use amount (do not let stored explicit % override)
   * - DTO both / neither → pass through; resolve uses explicit % else amount
   */
  private resolveHeaderDiscountOptions(
    dto: { discountPercentage?: number; discountAmount?: number },
    order: { discountPercentage: number; discountAmount: number },
  ): { discountPercentage?: number; discountAmount?: number } {
    const hasPct = dto.discountPercentage !== undefined;
    const hasAmt = dto.discountAmount !== undefined;

    if (hasPct && !hasAmt) {
      return { discountPercentage: Number(dto.discountPercentage) };
    }
    if (hasAmt && !hasPct) {
      return { discountAmount: Number(dto.discountAmount) };
    }
    if (hasPct && hasAmt) {
      const pct = Number(dto.discountPercentage);
      if (isExplicitDiscountPercentage(pct)) {
        return { discountPercentage: pct };
      }
      return {
        discountPercentage: pct,
        discountAmount: Number(dto.discountAmount),
      };
    }

    const orderPct = Number(order.discountPercentage);
    if (isExplicitDiscountPercentage(orderPct)) {
      return { discountPercentage: orderPct };
    }
    return {
      discountPercentage: orderPct,
      discountAmount: Number(order.discountAmount),
    };
  }

  private computeOrderTotals(
    lines: ResolvedSaleOrderLine[],
    options: {
      deliveryCost?: number;
      taxPercentage?: number;
      discountPercentage?: number;
      discountAmount?: number;
      taxAmount?: number;
    },
  ): SaleOrderTotals {
    const orderTotal = this.roundAmount(
      lines.reduce((sum, line) => sum + line.totalAmount, 0),
    );
    const deliveryCost = this.roundAmount(Number(options.deliveryCost ?? 0));
    // Explicit % (1–2 digits, optional 1–2 decimals) → from %; else discountAmount.
    const { discountPercentage, discountAmount } =
      resolveDiscountFromAmountOrPercentage({
        baseAmount: orderTotal,
        discountAmount: options.discountAmount,
        discountPercentage: options.discountPercentage,
        roundAmount: (value) => this.roundAmount(value),
      });
    const taxableBase = this.roundAmount(orderTotal - discountAmount);
    const taxPercentage = this.roundAmount(options.taxPercentage ?? 0);
    const taxAmount =
      options.taxAmount != null
        ? this.roundAmount(options.taxAmount)
        : this.roundAmount((taxableBase * taxPercentage) / 100);
    const totalAmount = this.roundAmount(
      taxableBase + taxAmount + deliveryCost,
    );

    return {
      orderTotal,
      deliveryCost,
      taxPercentage,
      taxAmount,
      discountPercentage,
      discountAmount,
      totalAmount,
    };
  }

  private async assertWarehouseForBusiness(
    manager: EntityManager,
    businessId: string,
    warehouseId: string,
  ): Promise<void> {
    const warehouse = await manager.getRepository(Warehouse).findOne({
      where: { id: warehouseId, businessId, deletedAt: IsNull() },
    });

    if (!warehouse) {
      throw new NotFoundException(`Warehouse ${warehouseId} not found`);
    }
  }

  private async validateLineItems(
    manager: EntityManager,
    businessId: string,
    items: CreateSaleOrderItemDto[],
    options?: { allowInactiveServices?: boolean },
  ): Promise<ValidatedSaleOrderLines> {
    const productItems = items.filter((item) => isProductSaleItem(item));
    const serviceItems = items.filter((item) => isServiceSaleItem(item));

    for (const item of items) {
      if (isServiceSaleItem(item)) {
        if (
          !item.serviceId ||
          item.productId ||
          item.warehouseId ||
          item.uomId ||
          item.productFlavourId
        ) {
          throw new BadRequestException(
            'SERVICE items require serviceId and must not include product, warehouse, UOM or flavour',
          );
        }
      } else if (
        item.serviceId ||
        !item.productId ||
        !item.warehouseId ||
        !item.uomId
      ) {
        throw new BadRequestException(
          'PRODUCT items require productId, warehouseId and uomId and must not include serviceId',
        );
      }
    }

    const servicesById = new Map<string, Service>();
    const serviceIds = [
      ...new Set(serviceItems.map((item) => item.serviceId as string)),
    ];
    if (serviceIds.length) {
      const services = await manager.getRepository(Service).find({
        where: { id: In(serviceIds), businessId, isDelete: false },
      });
      if (services.length !== serviceIds.length) {
        throw new NotFoundException('One or more services were not found');
      }
      for (const service of services) {
        if (!service.isActive && !options?.allowInactiveServices) {
          throw new BadRequestException(
            `Service ${service.name} (${service.code}) is inactive`,
          );
        }
        servicesById.set(service.id, service);
      }
    }

    const pricingByKey = new Map<string, ProductPricing>();
    if (!productItems.length) {
      return { pricingByKey, servicesById };
    }

    const warehouseIds = [
      ...new Set(productItems.map((item) => item.warehouseId as string)),
    ];
    for (const warehouseId of warehouseIds) {
      await this.assertWarehouseForBusiness(manager, businessId, warehouseId);
    }

    const productIds = [
      ...new Set(productItems.map((item) => item.productId as string)),
    ];
    const uomIds = [
      ...new Set(productItems.map((item) => item.uomId as string)),
    ];

    const products = await manager.getRepository(Product).find({
      where: { id: In(productIds), businessId, isDelete: false },
    });

    if (products.length !== productIds.length) {
      throw new NotFoundException('One or more products were not found');
    }

    const uoms = await manager.getRepository(Uom).find({
      where: { id: In(uomIds), businessId },
    });

    if (uoms.length !== uomIds.length) {
      throw new NotFoundException('One or more UOMs were not found');
    }

    for (const item of productItems) {
      const pricing = await manager.getRepository(ProductPricing).findOne({
        where: { productId: item.productId, uomId: item.uomId },
      });

      if (!pricing) {
        throw new BadRequestException(
          `Product ${item.productId} has no pricing for UOM ${item.uomId}`,
        );
      }

      if (item.productFlavourId != null) {
        const flavour = await manager.getRepository(ProductFlavour).findOne({
          where: {
            id: item.productFlavourId,
            productId: item.productId,
          },
        });

        if (!flavour) {
          throw new BadRequestException(
            `Flavour ${item.productFlavourId} does not belong to product ${item.productId}`,
          );
        }
      }

      pricingByKey.set(`${item.productId}:${item.uomId}`, pricing);
    }

    return { pricingByKey, servicesById };
  }

  private buildResolvedLines(
    items: CreateSaleOrderItemDto[],
    validated: ValidatedSaleOrderLines,
  ): ResolvedSaleOrderLine[] {
    return items.map((item) => {
      if (isServiceSaleItem(item)) {
        const service = validated.servicesById.get(item.serviceId as string);
        if (!service) {
          throw new NotFoundException(`Service ${item.serviceId} not found`);
        }
        return this.resolveLineItem(item, null, service);
      }

      const pricing = validated.pricingByKey.get(
        `${item.productId}:${item.uomId}`,
      );
      if (!pricing) {
        throw new BadRequestException(
          `Product ${item.productId} has no pricing for UOM ${item.uomId}`,
        );
      }
      return this.resolveLineItem(item, pricing, null);
    });
  }

  private buildItemEntities(
    manager: EntityManager,
    saleOrderId: string,
    lines: ResolvedSaleOrderLine[],
  ): SaleOrderItem[] {
    const itemRepo = manager.getRepository(SaleOrderItem);
    return lines.map((line) =>
      itemRepo.create({
        saleOrderId,
        itemType: line.itemType,
        serviceId: line.serviceId,
        warehouseId: line.warehouseId,
        productId: line.productId,
        productFlavourId: line.productFlavourId,
        uomId: line.uomId,
        purchaseUnitPrice: line.purchaseUnitPrice,
        saleUnitPrice: line.saleUnitPrice,
        quantity: line.quantity,
        discountPercentage: line.discountPercentage,
        discountAmount: line.discountAmount,
        totalAmount: line.totalAmount,
        warranty: line.warranty,
      }),
    );
  }

  private orderRelations() {
    return {
      customer: true,
      createdByUser: true,
      items: {
        product: true,
        service: true,
        productFlavour: { flavour: true },
        uom: true,
        warehouse: true,
      },
    } as const;
  }

  private mapSaleWorkflowDeliveryNote(deliveryNote: DeliveryNote) {
    return {
      id: deliveryNote.id,
      deliveryNoteNumber: deliveryNote.deliveryNoteNumber,
      deliveryNoteDate: deliveryNote.deliveryNoteDate,
      status: deliveryNote.status,
      totalTaxAmount: deliveryNote.totalTaxAmount,
      totalDiscountAmount: deliveryNote.totalDiscountAmount,
      totalAmount: deliveryNote.totalAmount,
    };
  }

  private mapSaleWorkflowInvoice(invoice: SaleInvoice | null) {
    if (!invoice) {
      return null;
    }

    return {
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: invoice.invoiceDate,
      totalTaxAmount: invoice.totalTaxAmount,
      totalDiscountAmount: invoice.totalDiscountAmount,
      totalAmount: invoice.totalAmount,
    };
  }

  private async getCustomerBalanceSnapshot(
    tenantDb: DataSource,
    businessId: string,
    order: SaleOrder,
  ): Promise<CustomerBalanceSnapshot | null> {
    if (!order.customer?.receivableAccountId) {
      return null;
    }

    const deliveryNote = await tenantDb.getRepository(DeliveryNote).findOne({
      where: {
        saleOrderId: order.id,
        businessId,
        status: DeliveryNoteStatus.APPROVED,
      },
      order: {
        deliveryNoteDate: 'DESC',
        createdAt: 'DESC',
        id: 'DESC',
      },
      select: ['id'],
    });

    if (deliveryNote) {
      const transaction = await tenantDb.getRepository(Transaction).findOne({
        where: {
          businessId,
          chartOfAccountId: order.customer.receivableAccountId,
          referenceType: AccountTransactionReferenceType.DELIVERY_NOTE,
          referenceId: deliveryNote.id,
        },
        order: {
          transactionDate: 'DESC',
          createdAt: 'DESC',
          id: 'DESC',
        },
        select: [
          'id',
          'debitAmount',
          'creditAmount',
          'currentBalance',
          'transactionDate',
          'createdAt',
        ],
      });

      if (transaction) {
        const debitAmount = Number(transaction.debitAmount ?? 0);
        const creditAmount = Number(transaction.creditAmount ?? 0);
        const currentBalance = this.roundAmount(
          Number(transaction.currentBalance ?? 0),
        );

        return {
          previousBalance: this.roundAmount(
            currentBalance - debitAmount + creditAmount,
          ),
          currentBalance,
        };
      }
    }

    const lastTransaction = await tenantDb.getRepository(Transaction).findOne({
      where: {
        businessId,
        chartOfAccountId: order.customer.receivableAccountId,
      },
      order: {
        transactionDate: 'DESC',
        createdAt: 'DESC',
        id: 'DESC',
      },
      select: ['currentBalance'],
    });

    const previousBalance = this.roundAmount(
      Number(lastTransaction?.currentBalance ?? 0),
    );
    const orderTotal = this.roundAmount(Number(order.totalAmount ?? 0));

    return {
      previousBalance,
      currentBalance: this.roundAmount(previousBalance + orderTotal),
    };
  }

  private mapSaleOrder(
    order: SaleOrder,
    options?: {
      customerBalance?: CustomerBalanceSnapshot | null;
    },
  ) {
    const items = (order.items ?? []).map((item) => ({
      id: item.id,
      itemType: item.itemType ?? SaleItemType.PRODUCT,
      serviceId: item.serviceId ?? null,
      service: item.service
        ? {
            id: item.service.id,
            code: item.service.code,
            name: item.service.name,
          }
        : null,
      warehouseId: item.warehouseId,
      warehouse: item.warehouse
        ? {
            id: item.warehouse.id,
            code: item.warehouse.code,
            name: item.warehouse.name,
          }
        : null,
      productId: item.productId,
      product: item.product
        ? {
            id: item.product.id,
            name: item.product.name,
            skuCode: item.product.skuCode,
          }
        : null,
      productFlavourId: item.productFlavourId,
      productFlavour: item.productFlavour
        ? {
            id: item.productFlavour.id,
            flavourId: item.productFlavour.flavourId,
            flavour: item.productFlavour.flavour
              ? {
                  id: item.productFlavour.flavour.id,
                  name: item.productFlavour.flavour.name,
                }
              : null,
          }
        : null,
      uomId: item.uomId,
      uom: item.uom
        ? {
            id: item.uom.id,
            name: item.uom.name,
          }
        : null,
      purchaseUnitPrice: item.purchaseUnitPrice,
      saleUnitPrice: item.saleUnitPrice,
      quantity: item.quantity,
      discountPercentage: item.discountPercentage,
      discountAmount: item.discountAmount,
      totalAmount: item.totalAmount,
      warranty: item.warranty ?? null,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    }));

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      customerId: order.customerId,
      customer: order.customer
        ? {
            id: order.customer.id,
            code: order.customer.code,
            name: order.customer.name,
            type: order.customer.type,
            previousBalance:
              options?.customerBalance?.previousBalance ?? null,
            currentBalance: options?.customerBalance?.currentBalance ?? null,
          }
        : null,
      customerBalance: options?.customerBalance ?? null,
      orderStatus: order.orderStatus,
      isPrebooking: order.isPrebooking === true,
      orderTotal: order.orderTotal,
      deliveryCost: Number(order.deliveryCost ?? 0),
      taxPercentage: order.taxPercentage,
      taxAmount: order.taxAmount,
      discountPercentage: order.discountPercentage,
      discountAmount: order.discountAmount,
      totalAmount: order.totalAmount,
      notes: order.notes,
      orderDate: order.orderDate,
      createdBy: order.createdBy,
      createdByUser: order.createdByUser
        ? {
            id: order.createdByUser.id,
            name: order.createdByUser.name,
            email: order.createdByUser.email,
          }
        : null,
      items,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
    };
  }

  private async findOrderForBusiness(
    tenantDb: DataSource,
    businessId: string,
    orderId: string,
  ): Promise<SaleOrder> {
    const order = await tenantDb
      .getRepository(SaleOrder)
      .createQueryBuilder('so')
      .leftJoinAndSelect('so.customer', 'customer')
      .leftJoinAndSelect('so.createdByUser', 'createdByUser')
      .leftJoinAndSelect('so.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .leftJoinAndSelect('items.service', 'service')
      .leftJoinAndSelect('items.productFlavour', 'productFlavour')
      .leftJoinAndSelect('productFlavour.flavour', 'flavour')
      .leftJoinAndSelect('items.uom', 'uom')
      .leftJoinAndSelect('items.warehouse', 'warehouse')
      .where('so.id = :orderId', { orderId })
      .andWhere('so.businessId = :businessId', { businessId })
      .getOne();

    if (!order) {
      throw new NotFoundException('Sale order not found');
    }

    return order;
  }

  private async reserveSaleOrderStock(
    manager: EntityManager,
    businessId: string,
    order: SaleOrder,
  ): Promise<void> {
    const items = order.items ?? [];
    if (!items.length) {
      throw new BadRequestException(
        'Sale order must have at least one item to approve',
      );
    }

    // Service lines never touch stock.
    const productLines = items
      .filter((item) => isProductSaleItem(item) && item.quantity > 0)
      .map((item) => ({
        productId: item.productId as string,
        uomId: item.uomId as string,
        quantity: item.quantity,
        warehouseId: item.warehouseId as string,
      }));

    if (!productLines.length) {
      return;
    }

    await this.stockService.reserveStock(manager, {
      businessId,
      lines: productLines,
    });
  }

  private async createOrderWithStatus(
    tenantDb: DataSource,
    params: {
      businessId: string;
      actorUserId: string;
      orderStatus: OrderStatus;
      isPrebooking?: boolean;
      dto: CreateSaleOrderDto;
    },
  ): Promise<SaleOrder> { 
    await this.assertCustomerForBusiness(
      tenantDb,
      params.businessId,
      params.dto.customerId,
    );

    const orderNumber = await this.resolveOrderNumber(
      tenantDb,
      params.dto.orderNumber,
    );

    return tenantDb.transaction(async (manager) => {
      const validated = await this.validateLineItems(
        manager,
        params.businessId,
        params.dto.items,
      );
      const resolvedLines = this.buildResolvedLines(
        params.dto.items,
        validated,
      );
      const totals = this.computeOrderTotals(resolvedLines, {
        deliveryCost: params.dto.deliveryCost,
        taxPercentage: params.dto.taxPercentage,
        discountPercentage: params.dto.discountPercentage,
        discountAmount: params.dto.discountAmount,
      });

      const orderRepo = manager.getRepository(SaleOrder);
      const order = await orderRepo.save(
        orderRepo.create({
          orderNumber,
          deliveryCost: totals.deliveryCost,
          customerId: params.dto.customerId,
          businessId: params.businessId,
          orderStatus: params.orderStatus,
          isPrebooking: params.isPrebooking === true,
          orderTotal: totals.orderTotal,
          taxPercentage: totals.taxPercentage,
          taxAmount: totals.taxAmount,
          discountPercentage: totals.discountPercentage,
          discountAmount: totals.discountAmount,
          totalAmount: totals.totalAmount,
          notes: params.dto.notes?.trim() || null,
          createdBy: params.actorUserId,
          orderDate: new Date(params.dto.orderDate),
        }),
      );

      await manager
        .getRepository(SaleOrderItem)
        .save(this.buildItemEntities(manager, order.id, resolvedLines));

      const loaded = await orderRepo.findOneOrFail({
        where: { id: order.id },
        relations: this.orderRelations(),
      });

      if (params.orderStatus === OrderStatus.APPROVED) {
        await this.reserveSaleOrderStock(manager, params.businessId, loaded);
      }

      return loaded;
    });
  }

  private async syncOrderItems(
    manager: EntityManager,
    businessId: string,
    orderId: string,
    items: UpdateSaleOrderItemDto[],
    existingItems: SaleOrderItem[],
  ): Promise<void> {
    const validated = await this.validateLineItems(manager, businessId, items);
    const resolvedLines = this.buildResolvedLines(items, validated);

    const itemRepo = manager.getRepository(SaleOrderItem);
    const existingById = new Map(existingItems.map((row) => [row.id, row]));
    const keptItemIds = new Set<string>();

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const line = resolvedLines[index];

      if (item.id) {
        const existing = existingById.get(item.id);
        if (!existing || existing.saleOrderId !== orderId) {
          throw new NotFoundException(`Sale order item ${item.id} not found`);
        }
        keptItemIds.add(item.id);
        await itemRepo.update(existing.id, {
          itemType: line.itemType,
          serviceId: line.serviceId,
          warehouseId: line.warehouseId,
          productId: line.productId,
          productFlavourId: line.productFlavourId,
          uomId: line.uomId,
          purchaseUnitPrice: line.purchaseUnitPrice,
          saleUnitPrice: line.saleUnitPrice,
          quantity: line.quantity,
          discountPercentage: line.discountPercentage,
          discountAmount: line.discountAmount,
          totalAmount: line.totalAmount,
          warranty:
            item.warranty !== undefined
              ? line.warranty
              : (existing.warranty ?? null),
        });
        continue;
      }

      await itemRepo.save(
        itemRepo.create({
          saleOrderId: orderId,
          itemType: line.itemType,
          serviceId: line.serviceId,
          warehouseId: line.warehouseId,
          productId: line.productId,
          productFlavourId: line.productFlavourId,
          uomId: line.uomId,
          purchaseUnitPrice: line.purchaseUnitPrice,
          saleUnitPrice: line.saleUnitPrice,
          quantity: line.quantity,
          discountPercentage: line.discountPercentage,
          discountAmount: line.discountAmount,
          totalAmount: line.totalAmount,
          warranty: line.warranty,
        }),
      );
    }

    const idsToRemove = existingItems
      .filter((row) => !keptItemIds.has(row.id))
      .map((row) => row.id);

    if (idsToRemove.length > 0) {
      await itemRepo.delete({
        id: In(idsToRemove),
        saleOrderId: orderId,
      });
    }
  }

  async create(
    tenantDb: DataSource,
    businessId: string | undefined,
    dto: CreateSaleOrderDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const created = await this.createOrderWithStatus(tenantDb, {
      businessId: scopedBusinessId,
      actorUserId,
      orderStatus: OrderStatus.PENDING,
      dto,
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_CREATED',
      description: `Sale order ${created.orderNumber} created`,
      metadata: {
        saleOrderId: created.id,
        orderNumber: created.orderNumber,
        orderStatus: created.orderStatus,
      },
    });

    return { data: this.mapSaleOrder(created) };
  }

  /**
   * Creates a PREBOOKED sale order. Same payload as create; does not reserve stock.
   */
  async createPrebook(
    tenantDb: DataSource,
    businessId: string | undefined,
    dto: CreateSaleOrderDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const created = await this.createOrderWithStatus(tenantDb, {
      businessId: scopedBusinessId,
      actorUserId,
      orderStatus: OrderStatus.PREBOOKED,
      isPrebooking: true,
      dto,
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_PREBOOKED',
      description: `Sale order ${created.orderNumber} prebooked (no stock reserved)`,
      metadata: {
        saleOrderId: created.id,
        orderNumber: created.orderNumber,
        orderStatus: created.orderStatus,
      },
    });

    return { data: this.mapSaleOrder(created) };
  }

  async createAndApproved(
    tenantDb: DataSource,
    businessId: string | undefined,
    dto: CreateSaleOrderDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const created = await this.createOrderWithStatus(tenantDb, {
      businessId: scopedBusinessId,
      actorUserId,
      orderStatus: OrderStatus.APPROVED,
      dto,
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_CREATED_AND_APPROVED',
      description: `Sale order ${created.orderNumber} created, approved, and stock reserved`,
      metadata: {
        saleOrderId: created.id,
        orderNumber: created.orderNumber,
      },
    });

    return { data: this.mapSaleOrder(created) };
  }

  async createApproveAndSale(
    tenantDb: DataSource,
    businessId: string | undefined,
    dto: CreateSaleOrderDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const customer = await this.assertCustomerForBusiness(
      tenantDb,
      scopedBusinessId,
      dto.customerId,
    );

    if (!customer.receivableAccountId) {
      throw new BadRequestException(
        'Customer receivable account is required before approving delivery note',
      );
    }

    const orderNumber = await this.resolveOrderNumber(
      tenantDb,
      dto.orderNumber,
    );
    const validated = await this.validateLineItems(
      tenantDb.manager,
      scopedBusinessId,
      dto.items,
    );
    const resolvedLines = this.buildResolvedLines(dto.items, validated);
    const totals = this.computeOrderTotals(resolvedLines, {
      deliveryCost: dto.deliveryCost,
      taxPercentage: dto.taxPercentage,
      discountPercentage: dto.discountPercentage,
      discountAmount: dto.discountAmount,
    });

    const created = await tenantDb.transaction(async (manager) => {
      const orderRepo = manager.getRepository(SaleOrder);
      const order = await orderRepo.save(
        orderRepo.create({
          orderNumber,
          deliveryCost: totals.deliveryCost,
          customerId: dto.customerId,
          businessId: scopedBusinessId,
          orderStatus: OrderStatus.APPROVED,
          orderTotal: totals.orderTotal,
          taxPercentage: totals.taxPercentage,
          taxAmount: totals.taxAmount,
          discountPercentage: totals.discountPercentage,
          discountAmount: totals.discountAmount,
          totalAmount: totals.totalAmount,
          notes: dto.notes?.trim() || null,
          createdBy: actorUserId,
          orderDate: new Date(dto.orderDate),
        }),
      );

      await manager
        .getRepository(SaleOrderItem)
        .save(this.buildItemEntities(manager, order.id, resolvedLines));

      const loadedOrder = await orderRepo.findOneOrFail({
        where: { id: order.id },
        relations: this.orderRelations(),
      });

      await this.reserveSaleOrderStock(manager, scopedBusinessId, loadedOrder);

      const deliveryNote = await this.deliveryNoteService.createApprovedFromOrder(
        manager,
        {
          businessId: scopedBusinessId,
          order: loadedOrder,
          deliveryNoteDate: new Date(dto.orderDate),
          deliveryCost: dto.deliveryCost,
          taxPercentage: dto.taxPercentage,
          discountPercentage: dto.discountPercentage,
          notes: dto.notes,
          actorUserId,
        },
      );

      const saleInvoice = await manager.getRepository(SaleInvoice).findOne({
        where: { deliveryNoteId: deliveryNote.id, deletedAt: IsNull() },
      });

      return { order: loadedOrder, deliveryNote, saleInvoice };
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_CREATED_APPROVED_AND_SOLD',
      description: `Sale order ${created.order.orderNumber} created, approved, and sold`,
      metadata: {
        saleOrderId: created.order.id,
        orderNumber: created.order.orderNumber,
        deliveryNoteId: created.deliveryNote.id,
        deliveryNoteNumber: created.deliveryNote.deliveryNoteNumber,
        saleInvoiceId: created.saleInvoice?.id ?? null,
        invoiceNumber: created.saleInvoice?.invoiceNumber ?? null,
      },
    });

    return {
      data: {
        saleOrder: this.mapSaleOrder(created.order),
        deliveryNote: this.mapSaleWorkflowDeliveryNote(created.deliveryNote),
        saleInvoice: this.mapSaleWorkflowInvoice(created.saleInvoice),
      },
    };
  }

  /**
   * Approve existing PENDING SOs and create approved delivery note + sale invoice.
   * Per-id transaction: one failure does not roll back others.
   */
  private async approveAndSaleExistingOrder(
    tenantDb: DataSource,
    businessId: string,
    orderId: string,
    actorUserId: string,
  ) {
    return tenantDb.transaction(async (manager) => {
      const orderRepo = manager.getRepository(SaleOrder);
      const order = await orderRepo
        .createQueryBuilder('so')
        .leftJoinAndSelect('so.customer', 'customer')
        .leftJoinAndSelect('so.createdByUser', 'createdByUser')
        .leftJoinAndSelect('so.items', 'items')
        .leftJoinAndSelect('items.product', 'product')
        .leftJoinAndSelect('items.service', 'service')
        .leftJoinAndSelect('items.productFlavour', 'productFlavour')
        .leftJoinAndSelect('productFlavour.flavour', 'flavour')
        .leftJoinAndSelect('items.uom', 'uom')
        .leftJoinAndSelect('items.warehouse', 'warehouse')
        .where('so.id = :orderId', { orderId })
        .andWhere('so.businessId = :businessId', { businessId })
        .getOne();

      if (!order) {
        throw new NotFoundException('Sale order not found');
      }

      if (order.orderStatus === OrderStatus.APPROVED) {
        throw new BadRequestException('Sale order is already approved');
      }

      if (order.orderStatus === OrderStatus.CANCELLED) {
        throw new BadRequestException(
          'Cancelled sale orders cannot be approved and sold',
        );
      }

      if (!this.isDraftLikeStatus(order.orderStatus)) {
        throw new BadRequestException(
          'Only pending or prebooked sale orders can be approved and sold',
        );
      }

      if (!order.items?.length) {
        throw new BadRequestException('Sale order must have items');
      }

      const customer = order.customer;
      if (!customer) {
        throw new NotFoundException('Customer not found on sale order');
      }
      if (!customer.receivableAccountId) {
        throw new BadRequestException(
          'Customer receivable account is required before approving delivery note',
        );
      }

      const hasApprovedDeliveryNote = await manager
        .getRepository(DeliveryNote)
        .exists({
          where: {
            saleOrderId: order.id,
            businessId,
            status: DeliveryNoteStatus.APPROVED,
          },
        });
      if (hasApprovedDeliveryNote) {
        throw new BadRequestException(
          'Sale order already has an approved delivery note',
        );
      }

      order.orderStatus = OrderStatus.APPROVED;
      await orderRepo.save(order);

      const loadedOrder = await orderRepo.findOneOrFail({
        where: { id: order.id },
        relations: this.orderRelations(),
      });

      await this.reserveSaleOrderStock(manager, businessId, loadedOrder);

      const deliveryNote =
        await this.deliveryNoteService.createApprovedFromOrder(manager, {
          businessId,
          order: loadedOrder,
          deliveryNoteDate: new Date(loadedOrder.orderDate),
          deliveryCost: Number(loadedOrder.deliveryCost),
          taxPercentage: Number(loadedOrder.taxPercentage),
          discountPercentage: Number(loadedOrder.discountPercentage),
          notes: loadedOrder.notes,
          actorUserId,
        });

      const saleInvoice = await manager.getRepository(SaleInvoice).findOne({
        where: { deliveryNoteId: deliveryNote.id, deletedAt: IsNull() },
      });

      return { order: loadedOrder, deliveryNote, saleInvoice };
    });
  }

  async bulkApproveAndSale(
    tenantDb: DataSource,
    businessId: string | undefined,
    dto: BulkApproveAndSaleSaleOrdersDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const ids = [...new Set(dto.ids.map((id) => id.trim()).filter(Boolean))];

    if (!ids.length) {
      throw new BadRequestException('At least one sale order id is required');
    }

    const results: Array<{
      id: string;
      orderNumber?: string;
      status: 'success' | 'error';
      message?: string;
      saleOrder?: ReturnType<SaleOrderService['mapSaleOrder']>;
      deliveryNote?: ReturnType<
        SaleOrderService['mapSaleWorkflowDeliveryNote']
      >;
      saleInvoice?: ReturnType<SaleOrderService['mapSaleWorkflowInvoice']>;
    }> = [];

    let succeeded = 0;
    let failed = 0;

    for (const id of ids) {
      try {
        const created = await this.approveAndSaleExistingOrder(
          tenantDb,
          scopedBusinessId,
          id,
          actorUserId,
        );

        await this.activityLogService.recordActivityLog(tenantDb, {
          actorId: actorUserId,
          businessId: scopedBusinessId,
          action: 'SALE_ORDER_APPROVED_AND_SOLD',
          description: `Sale order ${created.order.orderNumber} approved and sold`,
          metadata: {
            saleOrderId: created.order.id,
            orderNumber: created.order.orderNumber,
            deliveryNoteId: created.deliveryNote.id,
            deliveryNoteNumber: created.deliveryNote.deliveryNoteNumber,
            saleInvoiceId: created.saleInvoice?.id ?? null,
            invoiceNumber: created.saleInvoice?.invoiceNumber ?? null,
            bulk: true,
          },
        });

        succeeded += 1;
        results.push({
          id,
          orderNumber: created.order.orderNumber,
          status: 'success',
          saleOrder: this.mapSaleOrder(created.order),
          deliveryNote: this.mapSaleWorkflowDeliveryNote(created.deliveryNote),
          saleInvoice: this.mapSaleWorkflowInvoice(created.saleInvoice),
        });
      } catch (error) {
        failed += 1;
        let orderNumber: string | undefined;
        try {
          const existing = await tenantDb
            .getRepository(SaleOrder)
            .findOne({ where: { id }, select: ['id', 'orderNumber'] });
          orderNumber = existing?.orderNumber;
        } catch {
          // ignore lookup failure for error row label
        }
        results.push({
          id,
          orderNumber,
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_BULK_APPROVE_AND_SALE',
      description: `Bulk approve and sale finished. Succeeded: ${succeeded}, Failed: ${failed}`,
      metadata: {
        total: ids.length,
        succeeded,
        failed,
        ids,
      },
    });

    return {
      total: ids.length,
      succeeded,
      failed,
      results,
    };
  }

  async list(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: {
      page: number;
      limit: number;
      search?: string;
      customerId?: string;
      cityId?: string;
      warehouseId?: string;
      orderStatus?: OrderStatus;
      startDate?: string;
      endDate?: string;
    },
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const page = Math.max(1, options.page);
    const limit = Math.max(1, options.limit);
    const skip = (page - 1) * limit;
    const { startDate: parsedStartDate, endDate: parsedEndDate } =
      parseDateRange(options.startDate, options.endDate);

    const qb = tenantDb
      .getRepository(SaleOrder)
      .createQueryBuilder('so')
      .leftJoinAndSelect('so.customer', 'customer')
      .leftJoinAndSelect('so.createdByUser', 'createdByUser')
      .leftJoinAndSelect('so.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .leftJoinAndSelect('items.service', 'service')
      .leftJoinAndSelect('items.productFlavour', 'productFlavour')
      .leftJoinAndSelect('productFlavour.flavour', 'flavour')
      .leftJoinAndSelect('items.uom', 'uom')
      .where('so.businessId = :businessId', {
        businessId: scopedBusinessId,
      });

    if (options.customerId) {
      qb.andWhere('so.customerId = :customerId', {
        customerId: options.customerId,
      });
    }

    if (options.cityId) {
      qb.andWhere('customer.cityId = :cityId', {
        cityId: options.cityId,
      });
    }

    if (options.warehouseId) {
      qb.andWhere(
        `EXISTS (
          SELECT 1 FROM sale_order_items soi
          WHERE soi."saleOrderId" = so.id
            AND soi."warehouseId" = :warehouseId
        )`,
        { warehouseId: options.warehouseId },
      );
    }

    if (options.orderStatus) {
      qb.andWhere('so.orderStatus = :orderStatus', {
        orderStatus: options.orderStatus,
      });
    }

    if (parsedStartDate) {
      qb.andWhere('so.orderDate >= :startDate', {
        startDate: startOfDay(parsedStartDate),
      });
    }

    if (parsedEndDate) {
      qb.andWhere('so.orderDate <= :endDate', {
        endDate: endOfDay(parsedEndDate),
      });
    }

    if (options.search?.trim()) {
      const search = `%${options.search.trim()}%`;
      qb.andWhere(
        new Brackets((sub) => {
          sub
            .where('so.orderNumber ILIKE :search', { search })
            .orWhere('customer.name ILIKE :search', { search })
            .orWhere('customer.code ILIKE :search', { search })
            ;
        }),
      );
    }

    const [[orders, total], analytics] = await Promise.all([
      qb
        .orderBy('so.orderDate', 'DESC')
        .skip(skip)
        .take(limit)
        .getManyAndCount(),
      this.listAnalyticsService.getDocumentAnalytics(
        tenantDb,
        scopedBusinessId,
        ListAnalyticsModule.SALE_ORDER,
      ),
    ]);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_LISTED',
      description: 'Sale orders listed',
      metadata: { total, page, limit },
    });

    return {
      data: orders.map((order) => this.mapSaleOrder(order)),
      meta: { total, page, limit },
      analytics,
    };
  }

  async view(
    tenantDb: DataSource,
    businessId: string | undefined,
    orderId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const order = await this.findOrderForBusiness(
      tenantDb,
      scopedBusinessId,
      orderId,
    );

    const customerBalance = await this.getCustomerBalanceSnapshot(
      tenantDb,
      scopedBusinessId,
      order,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_VIEWED',
      description: `Sale order ${order.orderNumber} viewed`,
      metadata: { saleOrderId: order.id },
    });

    return {
      data: this.mapSaleOrder(order, {
        customerBalance,
      }),
    };
  }

  async generatePdf(
    tenantDb: DataSource,
    businessId: string | undefined,
    orderId: string,
    actorUserId: string,
    showBalanceDetails = true,
    tenantId?: string,
    clientIp?: string,
    tenantName?: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const order = await this.findOrderForBusiness(
      tenantDb,
      scopedBusinessId,
      orderId,
    );
    const [customerBalance, business] = await Promise.all([
      this.getCustomerBalanceSnapshot(tenantDb, scopedBusinessId, order),
      tenantDb.getRepository(Business).findOne({
        where: { id: scopedBusinessId },
      }),
    ]);

    if (!business) {
      throw new NotFoundException('Business not found');
    }

    const mappedOrder = this.mapSaleOrder(order, { customerBalance });
    const logoDataUri = await this.pdfLogoService.fetchLogoDataUri(business.logo);
    const hiddenBalanceFields = showBalanceDetails
      ? {}
      : {
          previousBalance: '',
          previous_balance: '',
          currentBalance: '',
          current_balance: '',
          thisBill: '',
          this_bill: '',
          accountBalance: '',
          account_balance: '',
          balance: '',
        };
    const templateOrder = {
      ...mappedOrder,
      customer: mappedOrder.customer
        ? { ...mappedOrder.customer, ...hiddenBalanceFields }
        : mappedOrder.customer,
      customerBalance: mappedOrder.customerBalance
        ? { ...mappedOrder.customerBalance, ...hiddenBalanceFields }
        : mappedOrder.customerBalance,
      ...hiddenBalanceFields,
      invoice_no: mappedOrder.orderNumber,
      invoice_date: mappedOrder.orderDate,
      order_no: mappedOrder.orderNumber,
      order_date: mappedOrder.orderDate,
      vendor_code: mappedOrder.customer?.code ?? '',
      vendor_name: mappedOrder.customer?.name ?? '',
      vendor_address: order.customer?.address ?? '',
      vendor_city: '',
      total: mappedOrder.totalAmount,
      total_tax: mappedOrder.taxAmount,
      total_discount: mappedOrder.discountAmount,
      previous_balance: showBalanceDetails
        ? mappedOrder.customerBalance?.previousBalance ?? 0
        : '',
      current_balance: showBalanceDetails
        ? mappedOrder.customerBalance?.currentBalance ?? 0
        : '',
      this_bill: showBalanceDetails ? mappedOrder.totalAmount : '',
      items: mappedOrder.items.map((item) => ({
        ...item,
        ...getWarrantyPrintFields(item.warranty),
        product_id:
          item.service?.code ||
          item.product?.skuCode ||
          item.productId ||
          item.serviceId ||
          '',
        product_name: item.service?.name || item.product?.name || '',
        measurement_unit: item.uom?.name || '',
        unit_price: item.saleUnitPrice,
        rate: item.saleUnitPrice,
        qty: item.quantity,
        total: item.totalAmount,
        amount: item.totalAmount,
      })),
    };
    const html = await this.documentTemplateRendererService.render(
      tenantDb,
      scopedBusinessId,
      DocumentTemplateDocumentType.SALE_ORDER,
      {
        order: templateOrder,
        saleOrder: templateOrder,
        companyInfo: {
          name: business.name,
          legalName: business.legalName,
          address: business.address,
          phone: business.phone,
          mobile: business.phone,
          supportPhone: business.customerSupportNumber,
          currency: business.currency,
          logo: logoDataUri,
        },
        orderNumber: mappedOrder.orderNumber,
        showBalanceDetails,
      },
      tenantId,
      clientIp,
      actorUserId,
      buildPublicDocumentViewUrl('sale-order', order.id, tenantName),
    );
    const buffer = await this.pdfRendererService.renderHtmlToPdf({
      html,
      enforceSinglePage: false,
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_PDF_DOWNLOADED',
      description: `Sale order ${order.orderNumber} PDF downloaded`,
      metadata: { saleOrderId: order.id },
    });

    return {
      buffer,
      filename: `${safePdfFilenamePart(order.orderNumber)}.pdf`,
    };
  }

  async getProductSaleHistory(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: { partyId?: string; productId?: string; uomId?: string },
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const partyId = options.partyId?.trim();
    const productId = options.productId?.trim();
    const uomId = options.uomId?.trim();

    if (!partyId) {
      throw new BadRequestException('partyId is required');
    }
    if (!productId) {
      throw new BadRequestException('productId is required');
    }
    if (!uomId) {
      throw new BadRequestException('uomId is required');
    }

    const qb = tenantDb
      .getRepository(SaleOrderItem)
      .createQueryBuilder('soi')
      .innerJoinAndSelect('soi.saleOrder', 'so')
      .leftJoinAndSelect('soi.uom', 'uom')
      .where('so.businessId = :businessId', { businessId: scopedBusinessId })
      .andWhere('so.customerId = :partyId', { partyId })
      .andWhere('soi.productId = :productId', { productId })
      .andWhere('soi.uomId = :uomId', { uomId })
      .andWhere('so.orderStatus = :orderStatus', {
        orderStatus: OrderStatus.APPROVED,
      });

    const rows = await qb
      .orderBy('so.orderDate', 'DESC')
      .addOrderBy('so.createdAt', 'DESC')
      .addOrderBy('soi.createdAt', 'DESC')
      .take(3)
      .getMany();

    return {
      data: rows.map((item) => ({
        saleOrderId: item.saleOrderId,
        orderNumber: item.saleOrder.orderNumber,
        orderDate: item.saleOrder.orderDate,
        saleUnitPrice: Number(item.saleUnitPrice),
        quantity: item.quantity,
        uomId: item.uomId,
        uom: item.uom
          ? {
              id: item.uom.id,
              name: item.uom.name,
            }
          : null,
      })),
    };
  }

  async viewByCode(
    tenantDb: DataSource,
    businessId: string | undefined,
    orderNumber: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const code = orderNumber?.trim();
    if (!code) {
      throw new BadRequestException('Sale order code is required');
    }

    const match = await this.findSaleOrderByNumberForBusiness(
      tenantDb,
      scopedBusinessId,
      code,
    );
    if (!match) {
      throw new NotFoundException('Sale order not found');
    }

    return this.view(tenantDb, scopedBusinessId, match.id, actorUserId);
  }

  async edit(
    tenantDb: DataSource,
    businessId: string | undefined,
    orderId: string,
    dto: UpdateSaleOrderDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const order = await this.findOrderForBusiness(
      tenantDb,
      scopedBusinessId,
      orderId,
    );
    this.assertPendingStatus(order);

    if (dto.orderNumber !== undefined) {
      const nextNumber = dto.orderNumber.trim();
      if (!nextNumber) {
        throw new BadRequestException('Order number cannot be empty');
      }
      if (nextNumber !== order.orderNumber) {
        const taken = await tenantDb
          .getRepository(SaleOrder)
          .findOne({ where: { orderNumber: nextNumber } });
        if (taken) {
          throw new ConflictException(
            'Sale order with this order number already exists',
          );
        }
        order.orderNumber = nextNumber;
      }
    }
    if (dto.deliveryCost !== undefined) {
      order.deliveryCost = dto.deliveryCost;
    }

    if (dto.orderDate !== undefined) {
      order.orderDate = new Date(dto.orderDate);
    }

    if (dto.notes !== undefined) {
      order.notes = dto.notes?.trim() || null;
    }

    const existingItems = [...(order.items ?? [])];

    const updated = await tenantDb.transaction(async (manager) => {
      if (dto.items !== undefined) {
        await this.syncOrderItems(
          manager,
          scopedBusinessId,
          order.id,
          dto.items,
          existingItems,
        );
      }

      const itemsForTotals: CreateSaleOrderItemDto[] =
        dto.items ??
        existingItems.map((item) => ({
          itemType: item.itemType ?? SaleItemType.PRODUCT,
          serviceId: item.serviceId ?? undefined,
          warehouseId: item.warehouseId ?? undefined,
          productId: item.productId ?? undefined,
          uomId: item.uomId ?? undefined,
          productFlavourId: item.productFlavourId ?? undefined,
          quantity: item.quantity,
          purchaseUnitPrice: Number(item.purchaseUnitPrice),
          saleUnitPrice: Number(item.saleUnitPrice),
          discountPercentage: Number(item.discountPercentage),
          warranty: item.warranty ?? null,
        }));

      const validated = await this.validateLineItems(
        manager,
        scopedBusinessId,
        itemsForTotals,
        { allowInactiveServices: dto.items === undefined },
      );
      const resolvedLines = this.buildResolvedLines(itemsForTotals, validated);
      const totals = this.computeOrderTotals(resolvedLines, {
        deliveryCost:
          dto.deliveryCost !== undefined
            ? dto.deliveryCost
            : Number(order.deliveryCost ?? 0),
        taxPercentage: dto.taxPercentage ?? order.taxPercentage,
        ...this.resolveHeaderDiscountOptions(dto, order),
      });

      await manager.getRepository(SaleOrder).update(order.id, {
        orderNumber: order.orderNumber,
        deliveryCost: totals.deliveryCost,
        customerId: order.customerId,
        orderDate: order.orderDate,
        notes: order.notes,
        orderTotal: totals.orderTotal,
        taxPercentage: totals.taxPercentage,
        taxAmount: totals.taxAmount,
        discountPercentage: totals.discountPercentage,
        discountAmount: totals.discountAmount,
        totalAmount: totals.totalAmount,
      });

      return manager.getRepository(SaleOrder).findOneOrFail({
        where: { id: order.id },
        relations: this.orderRelations(),
      });
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_UPDATED',
      description: `Sale order ${updated.orderNumber} updated`,
      metadata: { saleOrderId: updated.id },
    });

    return { data: this.mapSaleOrder(updated) };
  }

  async editApproved(
    tenantDb: DataSource,
    businessId: string | undefined,
    orderId: string,
    dto: EditApprovedSaleOrderDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const order = await this.findOrderForBusiness(
      tenantDb,
      scopedBusinessId,
      orderId,
    );
    this.assertApprovedStatus(order);
    await this.assertNoSaleReturnsOnOrder(
      tenantDb,
      scopedBusinessId,
      order.id,
    );

    const existingItems = [...(order.items ?? [])];
    if (!existingItems.length) {
      throw new BadRequestException('Sale order has no line items');
    }

    const hasApprovedDn = await tenantDb.getRepository(DeliveryNote).exists({
      where: {
        saleOrderId: order.id,
        status: DeliveryNoteStatus.APPROVED,
      },
    });

    const customer = order.customer;
    if (!customer) {
      throw new NotFoundException('Customer not found on sale order');
    }
    if (hasApprovedDn && !customer.receivableAccountId) {
      throw new BadRequestException(
        'Customer receivable account is required before editing sale order with approved delivery notes',
      );
    }

    const updated = await tenantDb.transaction(async (manager) => {
      await this.syncApprovedOrderItems(
        manager,
        order.id,
        dto.items,
        existingItems,
      );

      const syncedItems = await manager.getRepository(SaleOrderItem).find({
        where: { saleOrderId: order.id },
      });

      const resolvedLines: ResolvedSaleOrderLine[] = syncedItems.map((item) => ({
        itemType: item.itemType ?? SaleItemType.PRODUCT,
        serviceId: item.serviceId ?? null,
        warehouseId: item.warehouseId,
        productId: item.productId,
        uomId: item.uomId,
        productFlavourId: item.productFlavourId ?? null,
        quantity: item.quantity,
        purchaseUnitPrice: Number(item.purchaseUnitPrice),
        saleUnitPrice: Number(item.saleUnitPrice),
        discountPercentage: Number(item.discountPercentage),
        discountAmount: Number(item.discountAmount),
        totalAmount: Number(item.totalAmount),
        warranty: item.warranty ?? null,
      }));

      const totals = this.computeOrderTotals(resolvedLines, {
        deliveryCost:
          dto.deliveryCost !== undefined
            ? dto.deliveryCost
            : Number(order.deliveryCost ?? 0),
        taxPercentage: dto.taxPercentage ?? order.taxPercentage,
        ...this.resolveHeaderDiscountOptions(dto, order),
        taxAmount: dto.taxAmount ?? order.taxAmount,
      });

      const orderDate = new Date(dto.orderDate);

      await manager.getRepository(SaleOrder).update(order.id, {
        orderDate,
        notes: dto.notes !== undefined ? dto.notes?.trim() || null : order.notes,
        deliveryCost: totals.deliveryCost,
        orderTotal: totals.orderTotal,
        taxPercentage: totals.taxPercentage,
        taxAmount: totals.taxAmount,
        discountPercentage: totals.discountPercentage,
        discountAmount: totals.discountAmount,
        totalAmount: totals.totalAmount,
      });

      const orderForCascade = await manager
        .getRepository(SaleOrder)
        .findOneOrFail({ where: { id: order.id } });
      orderForCascade.items = await manager.getRepository(SaleOrderItem).find({
        where: { saleOrderId: order.id },
      });
      orderForCascade.orderDate = orderDate;
      orderForCascade.deliveryCost = totals.deliveryCost;
      orderForCascade.orderTotal = totals.orderTotal;
      orderForCascade.taxPercentage = totals.taxPercentage;
      orderForCascade.taxAmount = totals.taxAmount;
      orderForCascade.discountPercentage = totals.discountPercentage;
      orderForCascade.discountAmount = totals.discountAmount;
      orderForCascade.totalAmount = totals.totalAmount;

      await this.deliveryNoteService.cascadeFromSaleOrder(
        manager,
        scopedBusinessId,
        orderForCascade,
        customer,
      );

      return manager.getRepository(SaleOrder).findOneOrFail({
        where: { id: order.id },
        relations: this.orderRelations(),
      });
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_EDITED_APPROVED',
      description: `Approved sale order ${updated.orderNumber} edited`,
      metadata: { saleOrderId: updated.id },
    });

    return { data: this.mapSaleOrder(updated) };
  }

  async delete(
    tenantDb: DataSource,
    businessId: string | undefined,
    orderId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const order = await this.findOrderForBusiness(
      tenantDb,
      scopedBusinessId,
      orderId,
    );

    const cascaded: {
      deliveryNoteIds: string[];
      invoiceIds: string[];
      saleReturnIds: string[];
      saleReturnVoucherIds: string[];
    } = {
      deliveryNoteIds: [],
      invoiceIds: [],
      saleReturnIds: [],
      saleReturnVoucherIds: [],
    };

    if (
      this.isDraftLikeStatus(order.orderStatus) ||
      order.orderStatus === OrderStatus.REJECTED
    ) {
      await tenantDb.getRepository(SaleOrder).remove(order);
    } else {
      await tenantDb.transaction(async (manager) => {
        const deliveryNotes = await manager.getRepository(DeliveryNote).find({
          where: { saleOrderId: order.id },
          relations: { items: { saleOrderItem: true }, customer: true },
        });
        const invoices = await manager.getRepository(SaleInvoice).find({
          where: { saleOrderId: order.id },
        });
        const invoiceIds = invoices.map((invoice) => invoice.id);
        const saleReturns = invoiceIds.length
          ? await manager.getRepository(SaleReturn).find({
              where: { saleInvoiceId: In(invoiceIds) },
              relations: { saleReturnItems: true },
            })
          : [];
        const returnVouchers = invoiceIds.length
          ? await manager.getRepository(SaleReturnVoucher).find({
              where: { invoiceId: In(invoiceIds) },
            })
          : [];

        cascaded.deliveryNoteIds = deliveryNotes.map((row) => row.id);
        cascaded.invoiceIds = invoiceIds;
        cascaded.saleReturnIds = saleReturns.map((row) => row.id);
        cascaded.saleReturnVoucherIds = returnVouchers.map((row) => row.id);

        const deliveredByItem = new Map<string, number>();
        for (const deliveryNote of deliveryNotes) {
          if (deliveryNote.status !== DeliveryNoteStatus.APPROVED) {
            continue;
          }
          for (const item of deliveryNote.items ?? []) {
            deliveredByItem.set(
              item.saleOrderItemId,
              (deliveredByItem.get(item.saleOrderItemId) ?? 0) +
                Number(item.deliveredQuantity),
            );
          }
        }

        for (const voucher of returnVouchers) {
          await this.saleReturnVoucherService.deleteInManager(
            manager,
            scopedBusinessId,
            voucher.id,
          );
        }

        for (const saleReturn of saleReturns) {
          await this.saleReturnService.removeForOrderCascade(
            manager,
            scopedBusinessId,
            saleReturn,
          );
        }

        for (const deliveryNote of deliveryNotes) {
          await this.deliveryNoteService.reverseApprovedEffects(
            manager,
            scopedBusinessId,
            deliveryNote,
          );
        }

        if (invoiceIds.length) {
          await manager.getRepository(SaleInvoice).delete(invoiceIds);
        }
        if (deliveryNotes.length) {
          await manager.getRepository(DeliveryNote).delete(
            deliveryNotes.map((row) => row.id),
          );
        }

        const leftoverLines = (order.items ?? [])
          .filter((item) => isProductSaleItem(item))
          .map((item) => ({
            warehouseId: item.warehouseId as string,
            productId: item.productId as string,
            uomId: item.uomId as string,
            quantity:
              Number(item.quantity) -
              (deliveredByItem.get(item.id) ?? 0),
          }))
          .filter((line) => line.quantity > 0);

        if (leftoverLines.length) {
          await this.stockService.releaseReservedStock(manager, {
            businessId: scopedBusinessId,
            lines: leftoverLines,
          });
        }

        await manager.getRepository(SaleOrder).delete(order.id);
      });
    }

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_DELETED',
      description: `Sale order ${order.orderNumber} deleted`,
      metadata: { saleOrderId: order.id, ...cascaded },
    });

    return {
      message: 'Sale order deleted',
      data: { id: order.id, orderNumber: order.orderNumber },
    };
  }

  async approve(
    tenantDb: DataSource,
    businessId: string | undefined,
    orderId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const order = await this.findOrderForBusiness(
      tenantDb,
      scopedBusinessId,
      orderId,
    );

    if (order.orderStatus === OrderStatus.APPROVED) {
      throw new BadRequestException('Sale order is already approved');
    }

    if (order.orderStatus === OrderStatus.CANCELLED) {
      throw new BadRequestException('Cancelled sale orders cannot be approved');
    }

    if (!this.isDraftLikeStatus(order.orderStatus)) {
      throw new BadRequestException(
        'Only pending or prebooked sale orders can be approved',
      );
    }

    const loaded = await tenantDb.transaction(async (manager) => {
      order.orderStatus = OrderStatus.APPROVED;
      const approved = await manager.getRepository(SaleOrder).save(order);
      const approvedOrder = await manager.getRepository(SaleOrder).findOneOrFail({
        where: { id: approved.id },
        relations: this.orderRelations(),
      });

      await this.reserveSaleOrderStock(
        manager,
        scopedBusinessId,
        approvedOrder,
      );

      return approvedOrder;
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_APPROVED',
      description: `Sale order ${loaded.orderNumber} approved and stock reserved`,
      metadata: { saleOrderId: loaded.id },
    });

    return { data: this.mapSaleOrder(loaded) };
  }

  async reject(
    tenantDb: DataSource,
    businessId: string | undefined,
    orderId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const order = await this.findOrderForBusiness(
      tenantDb,
      scopedBusinessId,
      orderId,
    );

    if (!this.isDraftLikeStatus(order.orderStatus)) {
      throw new BadRequestException(
        'Only pending or prebooked sale orders can be rejected',
      );
    }

    order.orderStatus = OrderStatus.REJECTED;
    const rejected = await tenantDb.getRepository(SaleOrder).save(order);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_REJECTED',
      description: `Sale order ${rejected.orderNumber} rejected`,
      metadata: { saleOrderId: rejected.id },
    });

    return {
      message: 'Sale order rejected',
      data: { id: rejected.id, orderNumber: rejected.orderNumber },
    };
  }

  private sanitizeSaleOrderImportText(value: unknown): string {
    if (typeof value !== 'string') {
      return typeof value === 'number' ? value.toString().trim() : '';
    }
    return value.trim();
  }

  private normalizeSaleOrderImportHeaderKey(key: string): string {
    return key.trim().toLowerCase().replace(/\s+/g, '');
  }

  private getSaleOrderImportRowValue(
    row: Record<string, unknown>,
    ...keys: string[]
  ): unknown {
    const normalizedRow = new Map<string, unknown>();
    for (const [key, value] of Object.entries(row)) {
      normalizedRow.set(this.normalizeSaleOrderImportHeaderKey(key), value);
    }
    for (const key of keys) {
      const value = normalizedRow.get(
        this.normalizeSaleOrderImportHeaderKey(key),
      );
      if (value !== undefined) {
        return value;
      }
    }
    return undefined;
  }

  private parseSaleOrderRowsFromFile(
    file: Express.Multer.File,
  ): SaleOrderImportRow[] {
    const extension = file.originalname.split('.').pop()?.toLowerCase();
    if (!extension || !['csv', 'xls', 'xlsx'].includes(extension)) {
      throw new BadRequestException('Only CSV, XLS, and XLSX files are supported');
    }

    const workbook = XLSX.read(file.buffer, { type: 'buffer' });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      return [];
    }

    const sheet = workbook.Sheets[firstSheetName];
    const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
      defval: '',
      raw: false,
    });

    const rows: SaleOrderImportRow[] = [];

    rawRows.forEach((row, index) => {
      const orderNumber = this.sanitizeSaleOrderImportText(
        this.getSaleOrderImportRowValue(row, 'code', 'orderNumber', 'ordernumber'),
      );
      if (!orderNumber || orderNumber.toLowerCase() === 'code') {
        return;
      }

      const customerName = this.sanitizeSaleOrderImportText(
        this.getSaleOrderImportRowValue(
          row,
          'customerName',
          'customer',
          'customername',
          'vendorName',
          'vendor',
          'vendorname',
        ),
      );
      const orderDate = this.sanitizeSaleOrderImportText(
        this.getSaleOrderImportRowValue(row, 'orderDate', 'orderdate'),
      );

      rows.push({
        row: index + 2,
        orderNumber,
        customerName,
        orderDate,
      });
    });

    return rows;
  }

  private async findCustomerByName(
    tenantDb: DataSource,
    businessId: string,
    customerName: string,
  ): Promise<Party | null> {
    return tenantDb.getRepository(Party).findOne({
      where: {
        businessId,
        name: customerName,
        type: In([PartyType.CUSTOMER, PartyType.BOTH]),
        deletedAt: IsNull(),
      },
      select: ['id', 'name'],
    });
  }

  private async saveImportedSaleOrder(
    tenantDb: DataSource,
    params: {
      businessId: string;
      actorUserId: string;
      orderNumber: string;
      customerId: string;
      orderDate: Date;
    },
  ): Promise<SaleOrder> {
    const totals = this.computeOrderTotals([], {});
    const orderRepo = tenantDb.getRepository(SaleOrder);

    return orderRepo.save(
      orderRepo.create({
        orderNumber: params.orderNumber,
        customerId: params.customerId,
        businessId: params.businessId,
        orderStatus: OrderStatus.PENDING,
        orderTotal: totals.orderTotal,
        deliveryCost: 0,
        taxPercentage: totals.taxPercentage,
        taxAmount: totals.taxAmount,
        discountPercentage: totals.discountPercentage,
        discountAmount: totals.discountAmount,
        totalAmount: totals.totalAmount,
        notes: null,
        createdBy: params.actorUserId,
        orderDate: params.orderDate,
      }),
    );
  }

  private async notifySaleOrderImportCompletion(
    tenantDb: DataSource,
    job: TenantJob,
    user: { userId: string; businessId: string },
    tenantCode: string,
    status: 'completed' | 'failed',
  ) {
    const title =
      status === 'completed'
        ? 'Sale order import completed'
        : 'Sale order import failed';
    const message =
      status === 'completed'
        ? `Import finished. Inserted: ${job.inserted}, Failed: ${job.failed}, Total: ${job.totalRows}`
        : `Import failed for ${job.fileName}. Please review import logs.`;

    await this.notificationService.createNotification(
      tenantDb,
      {
        userId: user.userId,
        title,
        businessId: user.businessId,
        message,
        type: 'sale_order_import',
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

  private async processSaleOrderImportJob(
    tenantDb: DataSource,
    jobId: string,
    rows: SaleOrderImportRow[],
    user: { userId: string; businessId: string },
    tenantCode: string,
  ) {
    this.tenantJobService.startJob(jobId);
    const orderRepo = tenantDb.getRepository(SaleOrder);

    for (const row of rows) {
      try {
        if (!row.customerName) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: row.orderNumber,
            status: 'error',
            error: 'Customer name is required',
          });
          continue;
        }

        if (!row.orderDate) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: row.orderNumber,
            status: 'error',
            error: 'Order date is required',
          });
          continue;
        }

        const parsedDate = new Date(row.orderDate);
        if (Number.isNaN(parsedDate.getTime())) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: row.orderNumber,
            status: 'error',
            error: 'Invalid order date',
          });
          continue;
        }

        const existing = await orderRepo.findOne({
          where: { orderNumber: row.orderNumber },
          select: ['id'],
        });
        if (existing) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: row.orderNumber,
            status: 'error',
            error: 'Already exists',
          });
          continue;
        }

        const customer = await this.findCustomerByName(
          tenantDb,
          user.businessId,
          row.customerName,
        );
        if (!customer) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: row.orderNumber,
            status: 'error',
            error: `Customer not found: ${row.customerName}`,
          });
          continue;
        }

        const created = await this.saveImportedSaleOrder(tenantDb, {
          businessId: user.businessId,
          actorUserId: user.userId,
          orderNumber: row.orderNumber,
          customerId: customer.id,
          orderDate: parsedDate,
        });

        this.tenantJobService.appendLog(jobId, {
          row: row.row,
          name: row.orderNumber,
          status: 'success',
          metadata: {
            saleOrderId: created.id,
            orderNumber: created.orderNumber,
            customerId: customer.id,
            customerName: customer.name,
          },
        });
      } catch (error) {
        this.tenantJobService.appendLog(jobId, {
          row: row.row,
          name: row.orderNumber,
          status: 'error',
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    const completedJob = this.tenantJobService.completeJob(jobId);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      businessId: user.businessId,
      action: 'TENANT_JOB_COMPLETED',
      description: `Sale order import completed for ${completedJob.fileName}`,
      metadata: {
        jobId: completedJob.id,
        jobType: completedJob.jobType,
        fileName: completedJob.fileName,
        totalRows: completedJob.totalRows,
        inserted: completedJob.inserted,
        failed: completedJob.failed,
      },
    });

    await this.notifySaleOrderImportCompletion(
      tenantDb,
      completedJob,
      user,
      tenantCode,
      'completed',
    );
  }

  async importSaleOrders(
    tenantDb: DataSource,
    file: Express.Multer.File,
    user: { userId: string; businessId: string },
    tenantCode: string,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('File is required');
    }

    const rows = this.parseSaleOrderRowsFromFile(file);
    if (!rows.length) {
      throw new BadRequestException('No sale order rows found in file');
    }

    const job = this.tenantJobService.createJob({
      tenantCode,
      businessId: user.businessId,
      jobType: 'SALE_ORDER_IMPORT',
      fileName: file.originalname,
      createdBy: user.userId,
      totalRows: rows.length,
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      businessId: user.businessId,
      action: 'TENANT_JOB_STARTED',
      description: `Sale order import started for ${file.originalname}`,
      metadata: {
        jobId: job.id,
        jobType: job.jobType,
        fileName: file.originalname,
        totalRows: rows.length,
      },
    });

    void this.processSaleOrderImportJob(
      tenantDb,
      job.id,
      rows,
      user,
      tenantCode,
    ).catch(async (error) => {
      this.tenantJobService.failJob(job.id);
      this.tenantJobService.appendLog(job.id, {
        row: 0,
        name: '',
        status: 'error',
        error: error instanceof Error ? error.message : 'Unknown processing failure',
      });
      const failedJob = this.tenantJobService.getJobById(
        job.id,
        tenantCode,
        user.userId,
      );

      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: user.userId,
        businessId: user.businessId,
        action: 'TENANT_JOB_FAILED',
        description: `Sale order import failed for ${file.originalname}`,
        metadata: {
          jobId: job.id,
          jobType: job.jobType,
          fileName: file.originalname,
          error: error instanceof Error ? error.message : String(error),
        },
      });
      await this.notifySaleOrderImportCompletion(
        tenantDb,
        failedJob,
        user,
        tenantCode,
        'failed',
      );
    });

    return {
      message: 'Sale order import started',
      jobId: job.id,
      status: job.status,
      totalRows: job.totalRows,
    };
  }

  private parseSaleOrderImportNumber(value: unknown): number | null {
    if (value === null || value === undefined || value === '') {
      return null;
    }
    const normalized =
      typeof value === 'number'
        ? value
        : typeof value === 'string'
          ? value.replace(/,/g, '').trim()
          : '';
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private parseSaleOrderItemRowsFromFile(
    file: Express.Multer.File,
  ): SaleOrderItemImportRow[] {
    const extension = file.originalname.split('.').pop()?.toLowerCase();
    if (!extension || !['csv', 'xls', 'xlsx'].includes(extension)) {
      throw new BadRequestException('Only CSV, XLS, and XLSX files are supported');
    }

    const workbook = XLSX.read(file.buffer, { type: 'buffer' });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      return [];
    }

    const sheet = workbook.Sheets[firstSheetName];
    const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
      defval: '',
      raw: false,
    });

    const rows: SaleOrderItemImportRow[] = [];

    rawRows.forEach((row, index) => {
      const orderNumber = this.sanitizeSaleOrderImportText(
        this.getSaleOrderImportRowValue(row, 'code', 'orderNumber', 'ordernumber'),
      );
      if (!orderNumber || orderNumber.toLowerCase() === 'code') {
        return;
      }

      const productTitle = this.sanitizeSaleOrderImportText(
        this.getSaleOrderImportRowValue(
          row,
          'productTitle',
          'producttitle',
          'title',
          'productName',
          'productname',
        ),
      );
      const measurementUnit = this.sanitizeSaleOrderImportText(
        this.getSaleOrderImportRowValue(
          row,
          'measurementUnit',
          'measurementunit',
          'uom',
        ),
      );
      const warehouseId = this.sanitizeSaleOrderImportText(
        this.getSaleOrderImportRowValue(row, 'warehouseId', 'warehouseid'),
      );
      const quantity =
        this.parseSaleOrderImportNumber(
          this.getSaleOrderImportRowValue(row, 'quantity', 'qty'),
        ) ?? 0;
      const purchaseUnitPrice =
        this.parseSaleOrderImportNumber(
          this.getSaleOrderImportRowValue(
            row,
            'purchaseUnitPrice',
            'purchaseunitprice',
          ),
        ) ?? 0;
      const saleUnitPrice =
        this.parseSaleOrderImportNumber(
          this.getSaleOrderImportRowValue(row, 'saleUnitPrice', 'saleunitprice'),
        ) ?? 0;
      const discountPercentage =
        this.parseSaleOrderImportNumber(
          this.getSaleOrderImportRowValue(
            row,
            'discountPercentage',
            'discountpercentage',
          ),
        ) ?? 0;

      rows.push({
        row: index + 2,
        orderNumber,
        productTitle,
        quantity,
        measurementUnit,
        purchaseUnitPrice,
        saleUnitPrice,
        discountPercentage,
        warehouseId,
      });
    });

    return rows;
  }

  private async findSaleOrderByNumberForBusiness(
    tenantDb: DataSource,
    businessId: string,
    orderNumber: string,
  ): Promise<SaleOrder | null> {
    return tenantDb.getRepository(SaleOrder).findOne({
      where: { orderNumber, businessId },
      select: [
        'id',
        'orderNumber',
        'orderStatus',
        'taxPercentage',
        'discountPercentage',
      ],
    });
  }

  private async findProductByNameForImport(
    tenantDb: DataSource,
    businessId: string,
    productTitle: string,
  ): Promise<Product | null> {
    return tenantDb.getRepository(Product).findOne({
      where: { name: productTitle, businessId, isDelete: false },
      select: ['id', 'name'],
    });
  }

  private async findUomByNameForImport(
    tenantDb: DataSource,
    businessId: string,
    measurementUnit: string,
  ): Promise<Uom | null> {
    return tenantDb.getRepository(Uom).findOne({
      where: { name: measurementUnit, businessId },
      select: ['id', 'name'],
    });
  }

  private resolveImportedSaleOrderLine(
    row: SaleOrderItemImportRow,
    productId: string,
    uomId: string,
    warehouseId: string,
    pricing: ProductPricing,
  ): ResolvedSaleOrderLine {
    const itemDto: CreateSaleOrderItemDto = {
      warehouseId,
      productId,
      uomId,
      quantity: row.quantity,
      purchaseUnitPrice: row.purchaseUnitPrice,
      saleUnitPrice: row.saleUnitPrice > 0 ? row.saleUnitPrice : undefined,
      discountPercentage: row.discountPercentage,
    };

    return this.resolveLineItem(itemDto, pricing, null);
  }

  private async recalculateOrderTotalsAfterItemImport(
    tenantDb: DataSource,
    orderId: string,
  ) {
    const order = await tenantDb.getRepository(SaleOrder).findOne({
      where: { id: orderId },
    });
    if (!order) {
      return;
    }

    const items = await tenantDb.getRepository(SaleOrderItem).find({
      where: { saleOrderId: orderId },
    });

    const resolvedLines: ResolvedSaleOrderLine[] = items.map((item) => ({
      itemType: item.itemType ?? SaleItemType.PRODUCT,
      serviceId: item.serviceId ?? null,
      warehouseId: item.warehouseId,
      productId: item.productId,
      uomId: item.uomId,
      productFlavourId: item.productFlavourId,
      quantity: item.quantity,
      purchaseUnitPrice: Number(item.purchaseUnitPrice),
      saleUnitPrice: Number(item.saleUnitPrice),
      discountPercentage: Number(item.discountPercentage),
      discountAmount: Number(item.discountAmount),
      totalAmount: Number(item.totalAmount),
      warranty: item.warranty ?? null,
    }));

    const totals = this.computeOrderTotals(resolvedLines, {
      deliveryCost: Number(order.deliveryCost),
      taxPercentage: Number(order.taxPercentage),
      discountPercentage: Number(order.discountPercentage),
      discountAmount: Number(order.discountAmount),
    });

    await tenantDb.getRepository(SaleOrder).update(orderId, {
      orderTotal: totals.orderTotal,
      deliveryCost: totals.deliveryCost,
      taxPercentage: totals.taxPercentage,
      taxAmount: totals.taxAmount,
      discountPercentage: totals.discountPercentage,
      discountAmount: totals.discountAmount,
      totalAmount: totals.totalAmount,
    });
  }

  private async notifySaleOrderItemsImportCompletion(
    tenantDb: DataSource,
    job: TenantJob,
    user: { userId: string; businessId: string },
    tenantCode: string,
    status: 'completed' | 'failed',
  ) {
    const title =
      status === 'completed'
        ? 'Sale order items import completed'
        : 'Sale order items import failed';
    const message =
      status === 'completed'
        ? `Import finished. Inserted: ${job.inserted}, Failed: ${job.failed}, Total: ${job.totalRows}`
        : `Import failed for ${job.fileName}. Please review import logs.`;

    await this.notificationService.createNotification(
      tenantDb,
      {
        userId: user.userId,
        title,
        businessId: user.businessId,
        message,
        type: 'sale_order_items_import',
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

  private async processSaleOrderItemsImportJob(
    tenantDb: DataSource,
    jobId: string,
    rows: SaleOrderItemImportRow[],
    user: { userId: string; businessId: string },
    tenantCode: string,
  ) {
    this.tenantJobService.startJob(jobId);
    const ordersToRecalculate = new Set<string>();

    for (const row of rows) {
      const rowLabel = `${row.orderNumber} / ${row.productTitle}`;

      try {
        if (!row.productTitle) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: rowLabel,
            status: 'error',
            error: 'Product title is required',
          });
          continue;
        }

        if (!row.measurementUnit) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: rowLabel,
            status: 'error',
            error: 'Measurement unit is required',
          });
          continue;
        }

        if (!row.warehouseId) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: rowLabel,
            status: 'error',
            error: 'Warehouse is required',
          });
          continue;
        }

        if (!row.quantity || row.quantity < 1) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: rowLabel,
            status: 'error',
            error: 'Quantity must be at least 1',
          });
          continue;
        }

        const order = await this.findSaleOrderByNumberForBusiness(
          tenantDb,
          user.businessId,
          row.orderNumber,
        );
        if (!order) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: rowLabel,
            status: 'error',
            error: `Sale order not found: ${row.orderNumber}`,
          });
          continue;
        }

        if (!this.isDraftLikeStatus(order.orderStatus)) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: rowLabel,
            status: 'error',
            error: 'Only pending or prebooked sale orders can receive imported items',
          });
          continue;
        }

        const product = await this.findProductByNameForImport(
          tenantDb,
          user.businessId,
          row.productTitle,
        );
        if (!product) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: rowLabel,
            status: 'error',
            error: `Product not found: ${row.productTitle}`,
          });
          continue;
        }

        const uom = await this.findUomByNameForImport(
          tenantDb,
          user.businessId,
          row.measurementUnit,
        );
        if (!uom) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: rowLabel,
            status: 'error',
            error: `Measurement unit not found: ${row.measurementUnit}`,
          });
          continue;
        }

        const pricing = await tenantDb.getRepository(ProductPricing).findOne({
          where: { productId: product.id, uomId: uom.id },
        });
        if (!pricing) {
          this.tenantJobService.appendLog(jobId, {
            row: row.row,
            name: rowLabel,
            status: 'error',
            error: `Product pricing not found for ${row.productTitle} (${row.measurementUnit})`,
          });
          continue;
        }

        const resolvedLine = this.resolveImportedSaleOrderLine(
          row,
          product.id,
          uom.id,
          row.warehouseId,
          pricing,
        );

        await tenantDb.transaction(async (manager) => {
          await this.assertWarehouseForBusiness(
            manager,
            user.businessId,
            row.warehouseId,
          );
          await manager
            .getRepository(SaleOrderItem)
            .save(this.buildItemEntities(manager, order.id, [resolvedLine]));
        });

        ordersToRecalculate.add(order.id);

        this.tenantJobService.appendLog(jobId, {
          row: row.row,
          name: rowLabel,
          status: 'success',
          metadata: {
            saleOrderId: order.id,
            orderNumber: order.orderNumber,
            productId: product.id,
            productPricingId: pricing.id,
            uomId: uom.id,
            warehouseId: row.warehouseId,
            totalAmount: resolvedLine.totalAmount,
          },
        });
      } catch (error) {
        this.tenantJobService.appendLog(jobId, {
          row: row.row,
          name: rowLabel,
          status: 'error',
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    for (const orderId of ordersToRecalculate) {
      await this.recalculateOrderTotalsAfterItemImport(tenantDb, orderId);
    }

    const completedJob = this.tenantJobService.completeJob(jobId);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      businessId: user.businessId,
      action: 'TENANT_JOB_COMPLETED',
      description: `Sale order items import completed for ${completedJob.fileName}`,
      metadata: {
        jobId: completedJob.id,
        jobType: completedJob.jobType,
        fileName: completedJob.fileName,
        totalRows: completedJob.totalRows,
        inserted: completedJob.inserted,
        failed: completedJob.failed,
      },
    });

    await this.notifySaleOrderItemsImportCompletion(
      tenantDb,
      completedJob,
      user,
      tenantCode,
      'completed',
    );
  }

  async importSaleOrderItems(
    tenantDb: DataSource,
    file: Express.Multer.File,
    user: { userId: string; businessId: string },
    tenantCode: string,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('File is required');
    }

    const rows = this.parseSaleOrderItemRowsFromFile(file);
    if (!rows.length) {
      throw new BadRequestException('No sale order item rows found in file');
    }

    const job = this.tenantJobService.createJob({
      tenantCode,
      businessId: user.businessId,
      jobType: 'SALE_ORDER_ITEMS_IMPORT',
      fileName: file.originalname,
      createdBy: user.userId,
      totalRows: rows.length,
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      businessId: user.businessId,
      action: 'TENANT_JOB_STARTED',
      description: `Sale order items import started for ${file.originalname}`,
      metadata: {
        jobId: job.id,
        jobType: job.jobType,
        fileName: file.originalname,
        totalRows: rows.length,
      },
    });

    void this.processSaleOrderItemsImportJob(
      tenantDb,
      job.id,
      rows,
      user,
      tenantCode,
    ).catch(async (error) => {
      this.tenantJobService.failJob(job.id);
      this.tenantJobService.appendLog(job.id, {
        row: 0,
        name: '',
        status: 'error',
        error: error instanceof Error ? error.message : 'Unknown processing failure',
      });
      const failedJob = this.tenantJobService.getJobById(
        job.id,
        tenantCode,
        user.userId,
      );

      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: user.userId,
        businessId: user.businessId,
        action: 'TENANT_JOB_FAILED',
        description: `Sale order items import failed for ${file.originalname}`,
        metadata: {
          jobId: job.id,
          jobType: job.jobType,
          fileName: file.originalname,
          error: error instanceof Error ? error.message : String(error),
        },
      });
      await this.notifySaleOrderItemsImportCompletion(
        tenantDb,
        failedJob,
        user,
        tenantCode,
        'failed',
      );
    });

    return {
      message: 'Sale order items import started',
      jobId: job.id,
      status: job.status,
      totalRows: job.totalRows,
    };
  }

  private toJsonNumber(value: unknown): number {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  private formatOrderDateForJson(orderDate: Date | string): string {
    if (typeof orderDate === 'string') {
      return orderDate.slice(0, 10);
    }
    return orderDate.toISOString().slice(0, 10);
  }

  private mapSaleOrderToJsonItem(order: SaleOrder): SaleOrderJsonItemDto {
    return {
      orderNumber: order.orderNumber,
      orderDate: this.formatOrderDateForJson(order.orderDate),
      customerCode: order.customer?.code ?? '',
      deliveryCost: this.toJsonNumber(order.deliveryCost),
      taxPercentage: this.toJsonNumber(order.taxPercentage),
      discountPercentage: this.toJsonNumber(order.discountPercentage),
      discountAmount: this.toJsonNumber(order.discountAmount),
      notes: order.notes ?? null,
      // JSON import/export is product-only; service lines are not exported.
      items: (order.items ?? [])
        .filter((item) => isProductSaleItem(item))
        .map((item) => ({
        warehouseCode: item.warehouse?.code ?? '',
        skuCode: item.product?.skuCode ?? '',
        uomName: item.uom?.name ?? '',
        productFlavourName: item.productFlavour?.flavour?.name ?? null,
        quantity: this.toJsonNumber(item.quantity),
        purchaseUnitPrice: this.toJsonNumber(item.purchaseUnitPrice),
        saleUnitPrice: this.toJsonNumber(item.saleUnitPrice),
        discountPercentage: this.toJsonNumber(item.discountPercentage),
        warranty: item.warranty ?? null,
      })),
    };
  }

  async exportSaleOrdersJson(
    tenantDb: DataSource,
    businessId: string | undefined,
    actorUserId: string,
    warehouseCode?: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const code = warehouseCode?.trim() || undefined;
    let warehouseId: string | undefined;

    if (code) {
      const warehouse = await this.findWarehouseByCode(
        tenantDb,
        scopedBusinessId,
        code,
      );
      if (!warehouse) {
        throw new NotFoundException(`Warehouse with code "${code}" not found`);
      }
      warehouseId = warehouse.id;
    }

    const qb = tenantDb
      .getRepository(SaleOrder)
      .createQueryBuilder('so')
      .leftJoinAndSelect('so.customer', 'customer')
      .leftJoinAndSelect('so.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .leftJoinAndSelect('items.uom', 'uom')
      .leftJoinAndSelect('items.warehouse', 'warehouse')
      .leftJoinAndSelect('items.productFlavour', 'productFlavour')
      .leftJoinAndSelect('productFlavour.flavour', 'flavour')
      .where('so.businessId = :businessId', { businessId: scopedBusinessId })
      .andWhere('so.orderStatus = :status', { status: OrderStatus.APPROVED });

    if (warehouseId) {
      qb.andWhere(
        `EXISTS (
          SELECT 1 FROM sale_order_items soi
          WHERE soi."saleOrderId" = so.id
            AND soi."warehouseId" = :warehouseId
        )`,
        { warehouseId },
      );
    }

    const orders = await qb
      .orderBy('so.orderNumber', 'ASC')
      .addOrderBy('items.createdAt', 'ASC')
      .getMany();

    const items = orders
      .map((order) => this.mapSaleOrderToJsonItem(order))
      .filter((order) => order.items.length > 0);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_ORDER_JSON_EXPORTED',
      description: 'Approved sale orders exported as JSON',
      metadata: {
        businessId: scopedBusinessId,
        count: items.length,
        orderStatus: OrderStatus.APPROVED,
        warehouseCode: code ?? null,
      },
    });

    return {
      format: SALESVINCE_EXPORT_FORMAT,
      version: 1,
      entity: JsonExportEntity.SALE_ORDERS,
      exportedAt: new Date().toISOString(),
      items,
    };
  }

  private sanitizeJsonEmptyStrings(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.sanitizeJsonEmptyStrings(item));
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, nested] of Object.entries(
        value as Record<string, unknown>,
      )) {
        out[key] =
          nested === '' ? null : this.sanitizeJsonEmptyStrings(nested);
      }
      return out;
    }
    return value;
  }

  private formatJsonValidationErrors(
    errors: ReturnType<typeof validateSync>,
  ): string {
    const walk = (list: typeof errors, prefix = ''): string[] => {
      const messages: string[] = [];
      for (const error of list) {
        const path = prefix ? `${prefix}.${error.property}` : error.property;
        messages.push(
          ...Object.values(error.constraints ?? {}).map(
            (msg) => `${path}: ${msg}`,
          ),
        );
        if (error.children?.length) {
          messages.push(...walk(error.children, path));
        }
      }
      return messages;
    };
    return walk(errors).join('; ');
  }

  private parseSaleOrderJsonImportFile(
    file: Express.Multer.File,
  ): SaleOrderJsonImportDto {
    if (!file?.buffer?.length) {
      throw new BadRequestException(
        'JSON file is required. Use multipart form-data field "file".',
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(file.buffer.toString('utf8'));
    } catch {
      throw new BadRequestException('Invalid JSON file');
    }

    const dto = plainToInstance(
      SaleOrderJsonImportDto,
      this.sanitizeJsonEmptyStrings(parsed),
      { enableImplicitConversion: true },
    );
    const errors = validateSync(dto, {
      whitelist: true,
      forbidNonWhitelisted: false,
    });
    if (errors.length) {
      throw new BadRequestException(
        this.formatJsonValidationErrors(errors) ||
          'Invalid sale order JSON import payload',
      );
    }

    if (dto.entity && dto.entity !== JsonExportEntity.SALE_ORDERS) {
      throw new BadRequestException(
        'entity must be "saleOrders" for sale order JSON import',
      );
    }

    return dto;
  }

  private resolveSaleOrderJsonImportMode(
    fileMode: JsonImportMode | undefined,
    bodyMode?: string,
  ): JsonImportMode {
    const raw = bodyMode?.trim() || fileMode;
    if (!raw) {
      return JsonImportMode.CREATE_ONLY;
    }
    if (raw === JsonImportMode.UPSERT || raw === JsonImportMode.CREATE_ONLY) {
      return JsonImportMode.CREATE_ONLY;
    }
    throw new BadRequestException('mode must be upsert or createOnly');
  }

  private async findCustomerByCode(
    tenantDb: DataSource,
    businessId: string,
    customerCode: string,
  ): Promise<Party | null> {
    return tenantDb.getRepository(Party).findOne({
      where: {
        businessId,
        code: customerCode,
        type: In([PartyType.CUSTOMER, PartyType.BOTH]),
        deletedAt: IsNull(),
      },
      select: ['id', 'code', 'name', 'type'],
    });
  }

  private async findWarehouseByCode(
    tenantDb: DataSource,
    businessId: string,
    warehouseCode: string,
  ): Promise<Warehouse | null> {
    return tenantDb.getRepository(Warehouse).findOne({
      where: {
        businessId,
        code: warehouseCode,
        deletedAt: IsNull(),
      },
      select: ['id', 'code', 'name'],
    });
  }

  private async findProductBySkuCode(
    tenantDb: DataSource,
    businessId: string,
    skuCode: string,
  ): Promise<Product | null> {
    return tenantDb.getRepository(Product).findOne({
      where: { businessId, skuCode, isDelete: false },
      select: ['id', 'skuCode', 'name'],
    });
  }

  private async findUomByNameForBusiness(
    tenantDb: DataSource,
    businessId: string,
    uomName: string,
  ): Promise<Uom | null> {
    return tenantDb.getRepository(Uom).findOne({
      where: { businessId, name: uomName },
      select: ['id', 'name'],
    });
  }

  private async findProductFlavourByName(
    tenantDb: DataSource,
    productId: string,
    flavourName: string,
  ): Promise<ProductFlavour | null> {
    return tenantDb
      .getRepository(ProductFlavour)
      .createQueryBuilder('pf')
      .innerJoinAndSelect('pf.flavour', 'flavour')
      .where('pf.productId = :productId', { productId })
      .andWhere('flavour.name = :flavourName', { flavourName })
      .getOne();
  }

  private async buildCreateDtoFromJsonItem(
    tenantDb: DataSource,
    businessId: string,
    item: SaleOrderJsonItemDto,
  ): Promise<CreateSaleOrderDto> {
    const customerCode = item.customerCode.trim();
    const customer = await this.findCustomerByCode(
      tenantDb,
      businessId,
      customerCode,
    );
    if (!customer) {
      throw new NotFoundException(`Customer code ${customerCode} not found`);
    }

    const lineItems: CreateSaleOrderItemDto[] = [];
    for (const [lineIndex, line] of item.items.entries()) {
      const warehouseCode = line.warehouseCode.trim();
      const skuCode = line.skuCode.trim();
      const uomName = line.uomName.trim();

      const warehouse = await this.findWarehouseByCode(
        tenantDb,
        businessId,
        warehouseCode,
      );
      if (!warehouse) {
        throw new NotFoundException(
          `Line ${lineIndex + 1}: warehouse code ${warehouseCode} not found`,
        );
      }

      const product = await this.findProductBySkuCode(
        tenantDb,
        businessId,
        skuCode,
      );
      if (!product) {
        throw new NotFoundException(
          `Line ${lineIndex + 1}: product SKU ${skuCode} not found`,
        );
      }

      const uom = await this.findUomByNameForBusiness(
        tenantDb,
        businessId,
        uomName,
      );
      if (!uom) {
        throw new NotFoundException(
          `Line ${lineIndex + 1}: UOM ${uomName} not found`,
        );
      }

      let productFlavourId: string | undefined;
      const flavourName = line.productFlavourName?.trim();
      if (flavourName) {
        const productFlavour = await this.findProductFlavourByName(
          tenantDb,
          product.id,
          flavourName,
        );
        if (!productFlavour) {
          throw new NotFoundException(
            `Line ${lineIndex + 1}: flavour ${flavourName} not found for product ${skuCode}`,
          );
        }
        productFlavourId = String(productFlavour.id);
      }

      lineItems.push({
        warehouseId: warehouse.id,
        productId: product.id,
        uomId: uom.id,
        ...(productFlavourId ? { productFlavourId } : {}),
        quantity: line.quantity,
        ...(line.purchaseUnitPrice !== undefined
          ? { purchaseUnitPrice: line.purchaseUnitPrice }
          : {}),
        ...(line.saleUnitPrice !== undefined
          ? { saleUnitPrice: line.saleUnitPrice }
          : {}),
        ...(line.discountPercentage !== undefined
          ? { discountPercentage: line.discountPercentage }
          : {}),
        ...(line.warranty !== undefined ? { warranty: line.warranty } : {}),
      });
    }

    return {
      orderNumber: item.orderNumber.trim(),
      customerId: customer.id,
      orderDate: item.orderDate,
      ...(item.deliveryCost !== undefined
        ? { deliveryCost: item.deliveryCost }
        : {}),
      ...(item.taxPercentage !== undefined
        ? { taxPercentage: item.taxPercentage }
        : {}),
      ...(item.discountPercentage !== undefined
        ? { discountPercentage: item.discountPercentage }
        : {}),
      ...(item.discountAmount !== undefined
        ? { discountAmount: item.discountAmount }
        : {}),
      ...(item.notes != null && String(item.notes).trim() !== ''
        ? { notes: String(item.notes).trim() }
        : {}),
      items: lineItems,
    };
  }

  private async notifySaleOrderJsonImportCompletion(
    tenantDb: DataSource,
    job: TenantJob,
    user: { userId: string; businessId: string },
    tenantCode: string,
    status: 'completed' | 'failed',
  ) {
    const title =
      status === 'completed'
        ? 'Sale order JSON import completed'
        : 'Sale order JSON import failed';
    const message =
      status === 'completed'
        ? `Import finished. Inserted: ${job.inserted}, Failed: ${job.failed}, Total: ${job.totalRows}`
        : `Import failed for ${job.fileName}. Please review import logs.`;

    await this.notificationService.createNotification(
      tenantDb,
      {
        userId: user.userId,
        title,
        businessId: user.businessId,
        message,
        type: 'sale_order_json_import',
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

  private async processSaleOrderJsonImportJob(
    tenantDb: DataSource,
    jobId: string,
    items: SaleOrderJsonItemDto[],
    mode: JsonImportMode,
    user: { userId: string; businessId: string },
    tenantCode: string,
  ) {
    this.tenantJobService.startJob(jobId);
    const scopedBusinessId = user.businessId;
    let created = 0;
    let skipped = 0;

    for (const [index, item] of items.entries()) {
      const key = item.orderNumber?.trim() || `row-${index + 1}`;
      try {
        const orderNumber = item.orderNumber.trim();
        const existing = await tenantDb.getRepository(SaleOrder).findOne({
          where: { orderNumber },
          select: ['id', 'orderNumber'],
        });

        if (existing) {
          skipped += 1;
          this.tenantJobService.appendLog(jobId, {
            row: index + 1,
            name: key,
            status: 'error',
            error: `Sale order ${orderNumber} already exists`,
            metadata: {
              outcome: 'skipped',
              saleOrderId: existing.id,
              mode,
            },
          });
          continue;
        }

        const createDto = await this.buildCreateDtoFromJsonItem(
          tenantDb,
          scopedBusinessId,
          item,
        );
        const createdOrder = await this.create(
          tenantDb,
          scopedBusinessId,
          createDto,
          user.userId,
        );
        created += 1;
        this.tenantJobService.appendLog(jobId, {
          row: index + 1,
          name: createdOrder.data.orderNumber,
          status: 'success',
          metadata: {
            outcome: 'created',
            saleOrderId: createdOrder.data.id,
            orderNumber: createdOrder.data.orderNumber,
            orderStatus: createdOrder.data.orderStatus,
          },
        });
      } catch (error) {
        this.tenantJobService.appendLog(jobId, {
          row: index + 1,
          name: key,
          status: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const completedJob = this.tenantJobService.completeJob(jobId);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      businessId: scopedBusinessId,
      action: 'TENANT_JOB_COMPLETED',
      description: `Sale order JSON import completed for ${completedJob.fileName}`,
      metadata: {
        jobId: completedJob.id,
        jobType: completedJob.jobType,
        fileName: completedJob.fileName,
        totalRows: completedJob.totalRows,
        inserted: completedJob.inserted,
        failed: completedJob.failed,
        created,
        skipped,
        mode,
      },
    });

    await this.notifySaleOrderJsonImportCompletion(
      tenantDb,
      completedJob,
      user,
      tenantCode,
      'completed',
    );
  }

  async importSaleOrdersJson(
    tenantDb: DataSource,
    file: Express.Multer.File,
    user: { userId: string; businessId: string },
    tenantCode: string,
    bodyMode?: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(user.businessId);
    const dto = this.parseSaleOrderJsonImportFile(file);
    const mode = this.resolveSaleOrderJsonImportMode(
      dto.options?.mode,
      bodyMode,
    );

    const job = this.tenantJobService.createJob({
      tenantCode,
      businessId: scopedBusinessId,
      jobType: 'SALE_ORDER_JSON_IMPORT',
      fileName: file.originalname || 'sale-orders.json',
      createdBy: user.userId,
      totalRows: dto.items.length,
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      businessId: scopedBusinessId,
      action: 'TENANT_JOB_STARTED',
      description: `Sale order JSON import started for ${job.fileName}`,
      metadata: {
        jobId: job.id,
        jobType: job.jobType,
        fileName: job.fileName,
        totalRows: job.totalRows,
        mode,
      },
    });

    void this.processSaleOrderJsonImportJob(
      tenantDb,
      job.id,
      dto.items,
      mode,
      user,
      tenantCode,
    ).catch(async (error) => {
      this.tenantJobService.failJob(job.id);
      this.tenantJobService.appendLog(job.id, {
        row: 0,
        name: '',
        status: 'error',
        error:
          error instanceof Error ? error.message : 'Unknown processing failure',
      });
      const failedJob = this.tenantJobService.getJobById(
        job.id,
        tenantCode,
        user.userId,
      );

      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: user.userId,
        businessId: scopedBusinessId,
        action: 'TENANT_JOB_FAILED',
        description: `Sale order JSON import failed for ${job.fileName}`,
        metadata: {
          jobId: job.id,
          jobType: job.jobType,
          fileName: job.fileName,
          error: error instanceof Error ? error.message : String(error),
          mode,
        },
      });
      await this.notifySaleOrderJsonImportCompletion(
        tenantDb,
        failedJob,
        user,
        tenantCode,
        'failed',
      );
    });

    return {
      message: 'Sale order JSON import started',
      jobId: job.id,
      status: job.status,
      totalRows: job.totalRows,
      mode,
    };
  }
}
