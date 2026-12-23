import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Brackets, DataSource, EntityManager, IsNull } from 'typeorm';
import {
  DeliveryNote,
  DeliveryNoteItem,
  DeliveryNoteStatus,
} from 'src/tenant-db/entities/delivery-note.entity';
import {
  OrderStatus,
  SaleOrder,
  SaleOrderItem,
} from 'src/tenant-db/entities/sale-order.entity';
import { Party, PartyType } from 'src/tenant-db/entities/party.entity';
import { Business } from 'src/tenant-db/entities/business.entity';
import { BusinessSettings } from 'src/tenant-db/entities/business-settings.entity';
import { DocumentTemplateDocumentType } from 'src/master-db/entities/document-template-item.entity';
import { PdfLogoService, PdfRendererService, safePdfFilenamePart } from 'src/common/pdf';
import { ReferenceType } from 'src/tenant-db/entities/stock.entity';
import { AccountTransactionReferenceType } from 'src/tenant-db/entities/transaction.entity';
import { CreateDeliveryNoteDto } from '../../dto/delivery-note/create-delivery-note.dto';
import {
  CreateDeliveryNoteItemDto,
  CreateDeliveryNoteItemWarrantyDto,
} from '../../dto/delivery-note/create-delivery-note-item.dto';
import { UpdateDeliveryNoteDto } from '../../dto/delivery-note/update-delivery-note.dto';
import { UpdateDeliveryNoteItemDto } from '../../dto/delivery-note/update-delivery-note-item.dto';
import { ActivityLogService } from '../activity-log.service';
import {
  ListAnalyticsModule,
  ListAnalyticsService,
} from '../list-analytics.service';
import {
  SaleItemType,
  isProductSaleItem,
  isServiceSaleItem,
} from 'src/tenant-db/entities/sale-item-type';
import { StockService } from '../stock.service';
import { TransactionService } from '../transaction.service';
import { SaleInvoiceService } from './sale-invoice.service';
import { resolveSaleLedgerSystemAccounts } from 'src/tenant-db/helpers/sales-revenue-chart-of-account.helper';
import { BatchAllocation } from '../../utils/stock-batch.util';
import {
  allocateDiscountAmount,
  isExplicitDiscountPercentage,
  resolveDiscountFromAmountOrPercentage,
} from 'src/common/discount/resolve-discount';
import { getWarrantyPrintFields, normalizeWarranty } from '../../utils/normalize-warranty';
import { DocumentTemplateRendererService } from '../document-template-renderer.service';
import { PrintThemeService } from '../print-theme.service';
import { buildDeliveryNotePdfHtml } from './delivery-note-pdf.template';

const DELIVERY_NOTE_NUMBER_PREFIX = 'DN';

type ResolvedDeliveryNoteLine = {
  saleOrderItemId: string;
  itemType: SaleItemType;
  serviceId: string | null;
  warehouseId: string | null;
  productId: string | null;
  uomId: string | null;
  productFlavourId: string | null;
  orderedQuantity: number;
  deliveredQuantity: number;
  saleUnitPrice: number;
  discountPercentage: number;
  discountAmount: number;
  taxPercentage: number;
  taxAmount: number;
  totalAmount: number;
  warranty: string | null;
};

type DeliveryNoteTotals = {
  totalTaxAmount: number;
  totalDiscountAmount: number;
  totalAmount: number;
};

type CreateApprovedDeliveryNoteFromOrderInput = {
  businessId: string;
  order: SaleOrder;
  deliveryNoteDate: Date;
  deliveryCost?: number;
  taxPercentage?: number;
  discountPercentage?: number;
  notes?: string | null;
  actorUserId: string;
};

@Injectable()
export class DeliveryNoteService {
  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly stockService: StockService,
    private readonly transactionService: TransactionService,
    private readonly saleInvoiceService: SaleInvoiceService,
    private readonly listAnalyticsService: ListAnalyticsService,
    private readonly pdfRendererService: PdfRendererService,
    private readonly pdfLogoService: PdfLogoService,
    private readonly printThemeService: PrintThemeService,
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

  private computeCogsFromBatchAllocations(
    results: Array<{ batchAllocations: BatchAllocation[] }>,
  ): number {
    let total = 0;
    for (const result of results) {
      for (const allocation of result.batchAllocations ?? []) {
        total +=
          Number(allocation.quantity ?? 0) *
          Number(allocation.purchaseUnitPrice ?? 0);
      }
    }
    return this.roundAmount(total);
  }

  private computeCogsFromDeliveryNoteItems(
    items: DeliveryNoteItem[],
  ): number {
    let total = 0;
    for (const item of items) {
      if (!isProductSaleItem(item)) {
        continue;
      }
      const qty = Number(item.deliveredQuantity ?? 0);
      if (qty <= 0) {
        continue;
      }
      const unitCost = Number(item.saleOrderItem?.purchaseUnitPrice ?? 0);
      total += qty * unitCost;
    }
    return this.roundAmount(total);
  }

  private async resolveSaleLedgerAccounts(
    manager: EntityManager,
    businessId: string,
  ) {
    return resolveSaleLedgerSystemAccounts(manager, businessId);
  }

  private buildSaleJournalLines(params: {
    receivableAccountId: string;
    salesRevenueAccountId: string;
    cogsAccountId: string;
    inventoryAccountId: string;
    saleAmount: number;
    cogsAmount: number;
    description: string;
  }) {
    const lines = [
      {
        chartOfAccountId: params.receivableAccountId,
        debitAmount: params.saleAmount,
        description: params.description,
      },
      {
        chartOfAccountId: params.salesRevenueAccountId,
        creditAmount: params.saleAmount,
        description: params.description,
      },
    ];

    if (params.cogsAmount > 0) {
      lines.push(
        {
          chartOfAccountId: params.cogsAccountId,
          debitAmount: params.cogsAmount,
          description: params.description,
        },
        {
          chartOfAccountId: params.inventoryAccountId,
          creditAmount: params.cogsAmount,
          description: params.description,
        },
      );
    }

    return lines;
  }

  private assertPendingStatus(deliveryNote: DeliveryNote): void {
    if (deliveryNote.status !== DeliveryNoteStatus.PENDING) {
      throw new BadRequestException(
        'Only pending delivery notes can be modified',
      );
    }
  }

  private resolveCreateStatus(status?: DeliveryNoteStatus): DeliveryNoteStatus {
    const resolved = status ?? DeliveryNoteStatus.PENDING;
    if (
      resolved !== DeliveryNoteStatus.PENDING &&
      resolved !== DeliveryNoteStatus.APPROVED
    ) {
      throw new BadRequestException(
        'Delivery note status on create must be PENDING or APPROVED',
      );
    }
    return resolved;
  }

  private async resolveSaleOrderNumber(
    manager: EntityManager,
    deliveryNote: DeliveryNote,
  ): Promise<string> {
    if (deliveryNote.saleOrder?.orderNumber) {
      return deliveryNote.saleOrder.orderNumber;
    }

    const order = await manager.getRepository(SaleOrder).findOne({
      where: { id: deliveryNote.saleOrderId },
      select: ['orderNumber'],
    });
    if (!order) {
      throw new NotFoundException('Sale order not found for delivery note');
    }

    return order.orderNumber;
  }

  private deliveryNoteLedgerDescription(saleOrderNumber: string): string {
    return `Sale Order - ${saleOrderNumber}`;
  }

  private deliveryNoteRelations() {
    return {
      saleOrder: true,
      customer: true,
      items: {
        saleOrderItem: true,
        product: true,
        service: true,
        productFlavour: { flavour: true },
        uom: true,
        warehouse: true,
      },
    } as const;
  }

  private async generateDeliveryNoteNumber(
    repositorySource: DataSource | EntityManager,
  ): Promise<string> {
    const last = await repositorySource
      .getRepository(DeliveryNote)
      .createQueryBuilder('deliveryNote')
      .where('deliveryNote.deliveryNoteNumber LIKE :prefix', {
        prefix: `${DELIVERY_NOTE_NUMBER_PREFIX}-%`,
      })
      .orderBy('deliveryNote.deliveryNoteNumber', 'DESC')
      .getOne();

    let next = 1;
    if (last) {
      const suffix = last.deliveryNoteNumber.replace(
        `${DELIVERY_NOTE_NUMBER_PREFIX}-`,
        '',
      );
      next = (parseInt(suffix, 10) || 0) + 1;
    }

    return `${DELIVERY_NOTE_NUMBER_PREFIX}-${String(next).padStart(5, '0')}`;
  }

  private async assertCustomerForApproval(
    repositorySource: DataSource | EntityManager,
    businessId: string,
    customerId: string,
  ): Promise<Party> {
    const customer = await repositorySource.getRepository(Party).findOne({
      where: { id: customerId, businessId, deletedAt: IsNull() },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }
    if (
      customer.type !== PartyType.CUSTOMER &&
      customer.type !== PartyType.BOTH
    ) {
      throw new BadRequestException('Delivery note party must be a customer');
    }
    if (!customer.receivableAccountId) {
      throw new BadRequestException(
        'Customer receivable account is required before approving delivery note',
      );
    }

    return customer;
  }

  /** Product / service identity copied from a sale order line. */
  private lineIdentityFromSaleOrderItem(orderItem: SaleOrderItem): Pick<
    ResolvedDeliveryNoteLine,
    | 'itemType'
    | 'serviceId'
    | 'warehouseId'
    | 'productId'
    | 'uomId'
    | 'productFlavourId'
  > {
    if (isServiceSaleItem(orderItem)) {
      return {
        itemType: SaleItemType.SERVICE,
        serviceId: orderItem.serviceId ?? null,
        warehouseId: null,
        productId: null,
        uomId: null,
        productFlavourId: null,
      };
    }
    return {
      itemType: SaleItemType.PRODUCT,
      serviceId: null,
      warehouseId: orderItem.warehouseId,
      productId: orderItem.productId,
      uomId: orderItem.uomId,
      productFlavourId: orderItem.productFlavourId ?? null,
    };
  }

  /** Line financials mirrored from SO (prorated by delivered vs ordered qty). */
  private buildDnLineFromSaleOrderItem(
    orderItem: SaleOrderItem,
    deliveredQuantity: number,
  ): ResolvedDeliveryNoteLine {
    const orderQty = Number(orderItem.quantity);
    const receivedQty = deliveredQuantity;
    const ratio = orderQty > 0 ? receivedQty / orderQty : 0;
    const saleUnitPrice = this.roundAmount(Number(orderItem.saleUnitPrice));

    return {
      saleOrderItemId: orderItem.id,
      ...this.lineIdentityFromSaleOrderItem(orderItem),
      orderedQuantity: orderQty,
      deliveredQuantity: receivedQty,
      saleUnitPrice,
      discountPercentage: Number(orderItem.discountPercentage),
      discountAmount: this.roundAmount(Number(orderItem.discountAmount) * ratio),
      taxPercentage: 0,
      taxAmount: 0,
      totalAmount: this.roundAmount(Number(orderItem.totalAmount) * ratio),
      warranty: orderItem.warranty ?? null,
    };
  }

  private resolveLineFromSaleOrderItem(
    orderItem: SaleOrderItem,
    deliveredQuantity: number,
    headerTaxPercentage: number,
    warranty?: string | null,
  ): ResolvedDeliveryNoteLine {
    const saleUnitPrice = this.roundAmount(Number(orderItem.saleUnitPrice));
    const lineSubtotal = saleUnitPrice * deliveredQuantity;
    // Keep SO item % exact — do not round before converting to amount.
    const discountPercentage = Number(orderItem.discountPercentage);
    const discountAmount = this.roundAmount(
      (lineSubtotal * discountPercentage) / 100,
    );
    const taxableBase = this.roundAmount(lineSubtotal - discountAmount);
    const taxAmount = this.roundAmount(
      (taxableBase * headerTaxPercentage) / 100,
    );
    const totalAmount = this.roundAmount(taxableBase + taxAmount);

    return {
      saleOrderItemId: orderItem.id,
      ...this.lineIdentityFromSaleOrderItem(orderItem),
      orderedQuantity: orderItem.quantity,
      deliveredQuantity,
      saleUnitPrice,
      discountPercentage,
      discountAmount,
      taxPercentage: headerTaxPercentage,
      taxAmount,
      totalAmount,
      warranty:
        warranty !== undefined
          ? normalizeWarranty(warranty)
          : (orderItem.warranty ?? null),
    };
  }

  /**
   * Header discount for a DN share of the SO.
   * Rule: explicit user % (1–2 digits, optional 1–2 decimals) → from %;
   * otherwise use SO discountAmount proportionally (never re-derive from tiny %).
   */
  private headerDiscountFromSaleOrder(
    order: SaleOrder,
    lineBase: number,
  ): number {
    const soOrderTotal = Number(order.orderTotal);
    const soPercentage = Number(order.discountPercentage ?? 0);

    if (isExplicitDiscountPercentage(soPercentage)) {
      return this.roundAmount((lineBase * soPercentage) / 100);
    }

    return allocateDiscountAmount(
      Number(order.discountAmount ?? 0),
      soOrderTotal,
      lineBase,
      (value) => this.roundAmount(value),
    );
  }

  private lineBaseFromResolvedLines(
    lines: ResolvedDeliveryNoteLine[],
  ): number {
    return this.roundAmount(
      lines.reduce(
        (sum, line) =>
          sum +
          line.saleUnitPrice * line.deliveredQuantity -
          Number(line.discountAmount),
        0,
      ),
    );
  }

  private computeDeliveryNoteTotals(
    lines: ResolvedDeliveryNoteLine[],
    options: {
      deliveryCost?: number;
      taxPercentage?: number;
      discountPercentage?: number;
      headerDiscountAmount?: number;
    },
  ): DeliveryNoteTotals {
    const lineBase = this.lineBaseFromResolvedLines(lines);
    const deliveryCost = this.roundAmount(options.deliveryCost ?? 0);
    const resolved = resolveDiscountFromAmountOrPercentage({
      baseAmount: lineBase,
      discountPercentage: options.discountPercentage,
      discountAmount: options.headerDiscountAmount,
      roundAmount: (value) => this.roundAmount(value),
    });
    const totalDiscountAmount = resolved.discountAmount;
    const taxableBase = this.roundAmount(lineBase - totalDiscountAmount);
    const taxPercentage = this.roundAmount(options.taxPercentage ?? 0);
    const totalTaxAmount = this.roundAmount(
      (taxableBase * taxPercentage) / 100,
    );
    const totalAmount = this.roundAmount(
      taxableBase + totalTaxAmount + deliveryCost,
    );

    return { totalTaxAmount, totalDiscountAmount, totalAmount };
  }

  private buildItemEntities(
    manager: EntityManager,
    deliveryNoteId: string,
    lines: ResolvedDeliveryNoteLine[],
  ): DeliveryNoteItem[] {
    const itemRepo = manager.getRepository(DeliveryNoteItem);
    return lines.map((line) =>
      itemRepo.create({
        deliveryNoteId,
        saleOrderItemId: line.saleOrderItemId,
        itemType: line.itemType,
        serviceId: line.serviceId,
        warehouseId: line.warehouseId,
        productId: line.productId,
        productFlavourId: line.productFlavourId,
        uomId: line.uomId,
        orderedQuantity: line.orderedQuantity,
        deliveredQuantity: line.deliveredQuantity,
        saleUnitPrice: line.saleUnitPrice,
        discountPercentage: line.discountPercentage,
        discountAmount: line.discountAmount,
        taxPercentage: line.taxPercentage,
        taxAmount: line.taxAmount,
        totalAmount: line.totalAmount,
        warranty: line.warranty,
      }),
    );
  }

  private async getApprovedDeliveredBySaleOrderItem(
    manager: EntityManager,
    saleOrderId: string,
    excludeDeliveryNoteId?: string,
  ): Promise<Map<string, number>> {
    const qb = manager
      .getRepository(DeliveryNoteItem)
      .createQueryBuilder('item')
      .innerJoin('item.deliveryNote', 'deliveryNote')
      .where('deliveryNote.saleOrderId = :saleOrderId', { saleOrderId })
      .andWhere('deliveryNote.status = :status', {
        status: DeliveryNoteStatus.APPROVED,
      });

    if (excludeDeliveryNoteId) {
      qb.andWhere('deliveryNote.id != :excludeDeliveryNoteId', {
        excludeDeliveryNoteId,
      });
    }

    const rows = await qb
      .select('item.saleOrderItemId', 'saleOrderItemId')
      .addSelect('SUM(item.deliveredQuantity)', 'delivered')
      .groupBy('item.saleOrderItemId')
      .getRawMany<{ saleOrderItemId: string; delivered: string }>();

    const map = new Map<string, number>();
    for (const row of rows) {
      map.set(row.saleOrderItemId, Number(row.delivered) || 0);
    }
    return map;
  }

  private resolveCreateLines(
    order: SaleOrder,
    dtoItems: CreateDeliveryNoteItemDto[] | undefined,
    priorDelivered: Map<string, number>,
    headerTaxPercentage: number,
  ): ResolvedDeliveryNoteLine[] {
    const saleOrderItemsById = new Map(
      (order.items ?? []).map((item) => [item.id, item]),
    );

    const inputItems: Array<{
      saleOrderItemId: string;
      deliveredQuantity: number;
      warranty?: string | null;
    }> =
      dtoItems ??
      (order.items ?? []).map((item) => ({
        saleOrderItemId: item.id,
        deliveredQuantity: item.quantity - (priorDelivered.get(item.id) ?? 0),
      }));

    const seen = new Set<string>();
    const lines: ResolvedDeliveryNoteLine[] = [];

    for (const input of inputItems) {
      if (seen.has(input.saleOrderItemId)) {
        throw new BadRequestException(
          `Sale order item ${input.saleOrderItemId} is duplicated`,
        );
      }
      seen.add(input.saleOrderItemId);

      const orderItem = saleOrderItemsById.get(input.saleOrderItemId);
      if (!orderItem) {
        throw new BadRequestException(
          `Sale order item ${input.saleOrderItemId} not found on this order`,
        );
      }

      if (input.deliveredQuantity < 0) {
        throw new BadRequestException('Delivered quantity cannot be negative');
      }

      if (input.deliveredQuantity > orderItem.quantity) {
        throw new BadRequestException(
          `Delivered quantity cannot exceed ordered quantity for ${isServiceSaleItem(orderItem) ? 'service' : 'product'} ${orderItem.serviceId ?? orderItem.productId}`,
        );
      }

      const alreadyDelivered = priorDelivered.get(orderItem.id) ?? 0;
      if (alreadyDelivered + input.deliveredQuantity > orderItem.quantity) {
        throw new BadRequestException(
          `Total delivered quantity would exceed ordered quantity for ${isServiceSaleItem(orderItem) ? 'service' : 'product'} ${orderItem.serviceId ?? orderItem.productId}`,
        );
      }

      if (input.deliveredQuantity === 0) {
        continue;
      }

      lines.push(
        this.resolveLineFromSaleOrderItem(
          orderItem,
          input.deliveredQuantity,
          headerTaxPercentage,
          input.warranty,
        ),
      );
    }

    if (!lines.length) {
      throw new BadRequestException(
        'At least one line with delivered quantity is required',
      );
    }

    return lines;
  }

  private applyCreateWarrantyOverrides(
    order: SaleOrder,
    lines: ResolvedDeliveryNoteLine[],
    dtoItems: CreateDeliveryNoteItemWarrantyDto[] | undefined,
  ): void {
    if (!dtoItems?.length) {
      return;
    }

    const orderItemIds = new Set((order.items ?? []).map((item) => item.id));
    const warrantyBySaleOrderItemId = new Map<string, string | null | undefined>();

    for (const item of dtoItems) {
      if (!orderItemIds.has(item.saleOrderItemId)) {
        throw new BadRequestException(
          `Sale order item ${item.saleOrderItemId} not found on this order`,
        );
      }
      if (warrantyBySaleOrderItemId.has(item.saleOrderItemId)) {
        throw new BadRequestException(
          `Sale order item ${item.saleOrderItemId} is duplicated`,
        );
      }
      warrantyBySaleOrderItemId.set(item.saleOrderItemId, item.warranty);
    }

    for (const line of lines) {
      if (!warrantyBySaleOrderItemId.has(line.saleOrderItemId)) {
        continue;
      }
      const warranty = warrantyBySaleOrderItemId.get(line.saleOrderItemId);
      if (warranty !== undefined) {
        line.warranty = normalizeWarranty(warranty);
      }
    }
  }

  private resolveUpdateLines(
    order: SaleOrder,
    dtoItems: UpdateDeliveryNoteItemDto[],
    priorDelivered: Map<string, number>,
    headerTaxPercentage: number,
  ): ResolvedDeliveryNoteLine[] {
    return this.resolveCreateLines(
      order,
      dtoItems.map((item) => ({
        saleOrderItemId: item.saleOrderItemId,
        deliveredQuantity: item.deliveredQuantity,
        warranty: item.warranty,
      })),
      priorDelivered,
      headerTaxPercentage,
    );
  }

  private async findApprovedSaleOrder(
    tenantDb: DataSource,
    businessId: string,
    saleOrderId: string,
  ): Promise<SaleOrder> {
    const order = await tenantDb
      .getRepository(SaleOrder)
      .createQueryBuilder('so')
      .leftJoinAndSelect('so.items', 'items')
      .leftJoinAndSelect('so.customer', 'customer')
      .where('so.id = :saleOrderId', { saleOrderId })
      .andWhere('so.businessId = :businessId', { businessId })
      .getOne();

    if (!order) {
      throw new NotFoundException('Sale order not found for this business');
    }

    if (order.orderStatus === OrderStatus.CANCELLED) {
      throw new BadRequestException('Sale order has been cancelled');
    }

    if (order.orderStatus !== OrderStatus.APPROVED) {
      throw new NotFoundException(
        'Approved sale order not found for this business',
      );
    }
    if (!order.customer) {
      throw new BadRequestException('Sale order customer is required');
    }
    if (
      order.customer.type !== PartyType.CUSTOMER &&
      order.customer.type !== PartyType.BOTH
    ) {
      throw new BadRequestException('Sale order party must be a customer');
    }

    return order;
  }

  async createApprovedFromOrder(
    manager: EntityManager,
    input: CreateApprovedDeliveryNoteFromOrderInput,
  ): Promise<DeliveryNote> {
    const { businessId, order } = input;

    if (order.orderStatus !== OrderStatus.APPROVED) {
      throw new BadRequestException(
        'Sale order must be approved before creating an approved delivery note',
      );
    }

    if (!order.items?.length) {
      throw new BadRequestException('Sale order must have items');
    }

    const customer = await this.assertCustomerForApproval(
      manager,
      businessId,
      order.customerId,
    );
    const taxPercentage = this.roundAmount(
      input.taxPercentage ?? Number(order.taxPercentage),
    );
    const priorDelivered = await this.getApprovedDeliveredBySaleOrderItem(
      manager,
      order.id,
    );
    const resolvedLines = this.resolveCreateLines(
      order,
      undefined,
      priorDelivered,
      taxPercentage,
    );
    const lineBase = this.lineBaseFromResolvedLines(resolvedLines);
    const totals = this.computeDeliveryNoteTotals(resolvedLines, {
      deliveryCost: input.deliveryCost ?? Number(order.deliveryCost),
      taxPercentage,
      discountPercentage:
        input.discountPercentage ?? Number(order.discountPercentage),
      headerDiscountAmount: this.headerDiscountFromSaleOrder(order, lineBase),
    });
    const deliveryNoteNumber = await this.generateDeliveryNoteNumber(manager);
    const existingNumber = await manager.getRepository(DeliveryNote).findOne({
      where: { deliveryNoteNumber },
    });
    if (existingNumber) {
      throw new ConflictException(
        'Delivery note with this number already exists',
      );
    }

    const deliveryNoteRepo = manager.getRepository(DeliveryNote);
    const deliveryNote = await deliveryNoteRepo.save(
      deliveryNoteRepo.create({
        businessId,
        saleOrderId: order.id,
        customerId: order.customerId,
        deliveryNoteNumber,
        deliveryNoteDate: input.deliveryNoteDate,
        notes: input.notes?.trim() || null,
        deliveryCost: input.deliveryCost ?? Number(order.deliveryCost),
        totalTaxAmount: totals.totalTaxAmount,
        totalDiscountAmount: totals.totalDiscountAmount,
        totalAmount: totals.totalAmount,
        status: DeliveryNoteStatus.PENDING,
      }),
    );

    await manager
      .getRepository(DeliveryNoteItem)
      .save(this.buildItemEntities(manager, deliveryNote.id, resolvedLines));

    const loaded = await deliveryNoteRepo.findOneOrFail({
      where: { id: deliveryNote.id },
      relations: this.deliveryNoteRelations(),
    });

    return this.executeDeliveryNoteApproval(
      manager,
      businessId,
      loaded,
      customer,
    );
  }

  private async findDeliveryNoteForBusiness(
    tenantDb: DataSource,
    businessId: string,
    deliveryNoteId: string,
  ): Promise<DeliveryNote> {
    const deliveryNote = await tenantDb
      .getRepository(DeliveryNote)
      .createQueryBuilder('deliveryNote')
      .leftJoinAndSelect('deliveryNote.saleOrder', 'saleOrder')
      .leftJoinAndSelect('deliveryNote.customer', 'customer')
      .leftJoinAndSelect('deliveryNote.items', 'items')
      .leftJoinAndSelect('items.saleOrderItem', 'saleOrderItem')
      .leftJoinAndSelect('items.product', 'product')
      .leftJoinAndSelect('items.service', 'service')
      .leftJoinAndSelect('items.productFlavour', 'productFlavour')
      .leftJoinAndSelect('productFlavour.flavour', 'flavour')
      .leftJoinAndSelect('items.uom', 'uom')
      .where('deliveryNote.id = :deliveryNoteId', { deliveryNoteId })
      .andWhere('deliveryNote.businessId = :businessId', { businessId })
      .getOne();

    if (!deliveryNote) {
      throw new NotFoundException('Delivery note not found');
    }

    return deliveryNote;
  }

  private mapDeliveryNote(deliveryNote: DeliveryNote) {
    const items = (deliveryNote.items ?? []).map((item) => ({
      id: item.id,
      saleOrderItemId: item.saleOrderItemId,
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
      uom: item.uom ? { id: item.uom.id, name: item.uom.name } : null,
      orderedQuantity: item.orderedQuantity,
      deliveredQuantity: item.deliveredQuantity,
      saleUnitPrice: item.saleUnitPrice,
      discountPercentage: item.discountPercentage,
      discountAmount: item.discountAmount,
      taxPercentage: item.taxPercentage,
      taxAmount: item.taxAmount,
      totalAmount: item.totalAmount,
      warranty: item.warranty ?? null,
    }));

    return {
      id: deliveryNote.id,
      businessId: deliveryNote.businessId,
      saleOrderId: deliveryNote.saleOrderId,
      saleOrder: deliveryNote.saleOrder
        ? {
            id: deliveryNote.saleOrder.id,
            orderNumber: deliveryNote.saleOrder.orderNumber,
            orderStatus: deliveryNote.saleOrder.orderStatus,
          }
        : null,
      customerId: deliveryNote.customerId,
      customer: deliveryNote.customer
        ? {
            id: deliveryNote.customer.id,
            code: deliveryNote.customer.code,
            name: deliveryNote.customer.name,
            address: deliveryNote.customer.address,
            phone: deliveryNote.customer.phone,
            type: deliveryNote.customer.type,
          }
        : null,
      deliveryNoteNumber: deliveryNote.deliveryNoteNumber,
      deliveryNoteDate: deliveryNote.deliveryNoteDate,
      notes: deliveryNote.notes,
      deliveryCost: deliveryNote.deliveryCost,
      totalTaxAmount: deliveryNote.totalTaxAmount,
      totalDiscountAmount: deliveryNote.totalDiscountAmount,
      totalAmount: deliveryNote.totalAmount,
      status: deliveryNote.status,
      items,
      createdAt: deliveryNote.createdAt,
      updatedAt: deliveryNote.updatedAt,
    };
  }

  private async executeDeliveryNoteApproval(
    manager: EntityManager,
    businessId: string,
    deliveryNote: DeliveryNote,
    customer: Party,
  ): Promise<DeliveryNote> {
    if (deliveryNote.status === DeliveryNoteStatus.APPROVED) {
      const loaded = await manager.getRepository(DeliveryNote).findOneOrFail({
        where: { id: deliveryNote.id },
        relations: this.deliveryNoteRelations(),
      });
      await this.saleInvoiceService.createFromDeliveryNote(manager, loaded);
      return loaded;
    }

    if (deliveryNote.status !== DeliveryNoteStatus.PENDING) {
      throw new BadRequestException('Only pending delivery notes can be approved');
    }

    const items = deliveryNote.items ?? [];
    if (!items.length) {
      throw new BadRequestException(
        'Delivery note must have at least one item to approve',
      );
    }
    if (!customer.receivableAccountId) {
      throw new BadRequestException(
        'Customer receivable account is required before approving delivery note',
      );
    }

    // Service lines never touch stock; skip the stock call when there are no product lines.
    const productStockLines = items
      .filter((item) => isProductSaleItem(item) && item.deliveredQuantity > 0)
      .map((item) => ({
        productId: item.productId as string,
        uomId: item.uomId as string,
        quantity: item.deliveredQuantity,
        warehouseId: item.warehouseId as string,
      }));
    const stockResults = productStockLines.length
      ? await this.stockService.consumeReservedStockOut(manager, {
          businessId,
          referenceType: ReferenceType.SALE,
          lines: productStockLines,
        })
      : [];

    const saleAmount = this.roundAmount(Number(deliveryNote.totalAmount));
    const cogsAmount = this.computeCogsFromBatchAllocations(stockResults);
    const { salesRevenue, cogs, inventory } =
      await this.resolveSaleLedgerAccounts(manager, businessId);
    const description = this.deliveryNoteLedgerDescription(
      await this.resolveSaleOrderNumber(manager, deliveryNote),
    );

    // Dr Customer AR / Cr Sales Revenue; Dr COGS / Cr Inventory.
    await this.transactionService.postJournal(manager, {
      businessId,
      referenceType: AccountTransactionReferenceType.DELIVERY_NOTE,
      referenceId: deliveryNote.id,
      partyId: customer.id,
      transactionDate: deliveryNote.deliveryNoteDate,
      description,
      lines: this.buildSaleJournalLines({
        receivableAccountId: customer.receivableAccountId,
        salesRevenueAccountId: salesRevenue.id,
        cogsAccountId: cogs.id,
        inventoryAccountId: inventory.id,
        saleAmount,
        cogsAmount,
        description,
      }),
    });

    deliveryNote.status = DeliveryNoteStatus.APPROVED;
    await manager.getRepository(DeliveryNote).save(deliveryNote);

    const approved = await manager.getRepository(DeliveryNote).findOneOrFail({
      where: { id: deliveryNote.id },
      relations: this.deliveryNoteRelations(),
    });

    await this.saleInvoiceService.createFromDeliveryNote(manager, approved);

    return approved;
  }

  async reverseApprovedEffects(
    manager: EntityManager,
    businessId: string,
    deliveryNote: DeliveryNote,
  ): Promise<void> {
    if (deliveryNote.status !== DeliveryNoteStatus.APPROVED) {
      return;
    }

    // Only product lines moved stock out; service lines have nothing to receive back.
    const items = (deliveryNote.items ?? []).filter(
      (item) => isProductSaleItem(item) && Number(item.deliveredQuantity) > 0,
    );
    if (items.length) {
      const customerId = deliveryNote.customerId;
      const grouped = new Map<string, DeliveryNoteItem[]>();
      for (const item of items) {
        const warehouseKey = item.warehouseId as string;
        const rows = grouped.get(warehouseKey) ?? [];
        rows.push(item);
        grouped.set(warehouseKey, rows);
      }

      for (const [warehouseId, group] of grouped.entries()) {
        await this.stockService.receiveStockIn(manager, {
          businessId,
          warehouseId,
          vendorId: customerId,
          referenceType: ReferenceType.SALE,
          batchDate: deliveryNote.deliveryNoteDate,
          batchNumberPrefix: `${deliveryNote.deliveryNoteNumber}-REV`,
          lines: group.map((item) => ({
            productId: item.productId as string,
            uomId: item.uomId as string,
            quantity: Number(item.deliveredQuantity),
            purchaseUnitPrice: Number(item.saleOrderItem?.purchaseUnitPrice ?? 0),
            saleUnitPrice: Number(item.saleUnitPrice ?? 0),
          })),
        });
      }
    }

    await this.transactionService.deleteLedgerEntriesByReference(manager, {
      businessId,
      referenceType: AccountTransactionReferenceType.DELIVERY_NOTE,
      referenceId: deliveryNote.id,
    });
  }

  async reverseApproved(
    manager: EntityManager,
    businessId: string,
    deliveryNote: DeliveryNote,
  ): Promise<void> {
    await this.reverseApprovedEffects(manager, businessId, deliveryNote);
    deliveryNote.status = DeliveryNoteStatus.REVERSED;
    await manager.getRepository(DeliveryNote).save(deliveryNote);
  }

  async create(
    tenantDb: DataSource,
    businessId: string | undefined,
    dto: CreateDeliveryNoteDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const order = await this.findApprovedSaleOrder(
      tenantDb,
      scopedBusinessId,
      dto.saleOrderId,
    );

    // Create payload supplies saleOrderId + deliveryNoteDate (+ status for
    // create-and-approve). Quantities, header amounts, and notes come from SO.
    // Warranty copies from the sale order item unless items override it.
    const taxPercentage = this.roundAmount(Number(order.taxPercentage));
    const discountPercentage = Number(order.discountPercentage);
    const deliveryCost = this.roundAmount(Number(order.deliveryCost ?? 0));
    const priorDelivered = await this.getApprovedDeliveredBySaleOrderItem(
      tenantDb.manager,
      order.id,
    );
    const resolvedLines = this.resolveCreateLines(
      order,
      undefined,
      priorDelivered,
      taxPercentage,
    );
    this.applyCreateWarrantyOverrides(order, resolvedLines, dto.items);
    const lineBase = this.lineBaseFromResolvedLines(resolvedLines);
    const totals = this.computeDeliveryNoteTotals(resolvedLines, {
      deliveryCost,
      taxPercentage,
      discountPercentage,
      headerDiscountAmount: this.headerDiscountFromSaleOrder(order, lineBase),
    });

    const targetStatus = this.resolveCreateStatus(dto.status);
    const approveOnCreate = targetStatus === DeliveryNoteStatus.APPROVED;
    const customer = approveOnCreate
      ? await this.assertCustomerForApproval(
          tenantDb,
          scopedBusinessId,
          order.customerId,
        )
      : null;

    const deliveryNoteNumber = await this.generateDeliveryNoteNumber(tenantDb);

    const existingNumber = await tenantDb.getRepository(DeliveryNote).findOne({
      where: { deliveryNoteNumber },
    });
    if (existingNumber) {
      throw new ConflictException(
        'Delivery note with this number already exists',
      );
    }

    const created = await tenantDb.transaction(async (manager) => {
      const deliveryNoteRepo = manager.getRepository(DeliveryNote);
      const deliveryNote = await deliveryNoteRepo.save(
        deliveryNoteRepo.create({
          businessId: scopedBusinessId,
          saleOrderId: order.id,
          customerId: order.customerId,
          deliveryNoteNumber,
          deliveryNoteDate: new Date(dto.deliveryNoteDate),
          notes: order.notes?.trim() || null,
          deliveryCost,
          totalTaxAmount: totals.totalTaxAmount,
          totalDiscountAmount: totals.totalDiscountAmount,
          totalAmount: totals.totalAmount,
          status: DeliveryNoteStatus.PENDING,
        }),
      );

      await manager
        .getRepository(DeliveryNoteItem)
        .save(this.buildItemEntities(manager, deliveryNote.id, resolvedLines));

      const loaded = await deliveryNoteRepo.findOneOrFail({
        where: { id: deliveryNote.id },
        relations: this.deliveryNoteRelations(),
      });

      if (approveOnCreate) {
        return this.executeDeliveryNoteApproval(
          manager,
          scopedBusinessId,
          loaded,
          customer!,
        );
      }

      return loaded;
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: approveOnCreate
        ? 'DELIVERY_NOTE_CREATED_AND_APPROVED'
        : 'DELIVERY_NOTE_CREATED',
      description: approveOnCreate
        ? `Delivery note ${created.deliveryNoteNumber} created and approved from sale order ${order.orderNumber}`
        : `Delivery note ${created.deliveryNoteNumber} created from sale order ${order.orderNumber}`,
      metadata: {
        deliveryNoteId: created.id,
        deliveryNoteNumber: created.deliveryNoteNumber,
        saleOrderId: order.id,
        status: created.status,
      },
    });

    return { data: this.mapDeliveryNote(created) };
  }

  async list(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: {
      page: number;
      limit: number;
      search?: string;
      customerId?: string;
      saleOrderId?: string;
      status?: DeliveryNoteStatus;
    },
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const page = Math.max(1, options.page);
    const limit = Math.max(1, options.limit);
    const skip = (page - 1) * limit;

    const qb = tenantDb
      .getRepository(DeliveryNote)
      .createQueryBuilder('deliveryNote')
      .leftJoinAndSelect('deliveryNote.saleOrder', 'saleOrder')
      .leftJoinAndSelect('deliveryNote.customer', 'customer')
      .leftJoinAndSelect('deliveryNote.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .leftJoinAndSelect('items.service', 'service')
      .where('deliveryNote.businessId = :businessId', {
        businessId: scopedBusinessId,
      });

    if (options.customerId) {
      qb.andWhere('deliveryNote.customerId = :customerId', {
        customerId: options.customerId,
      });
    }
    if (options.saleOrderId) {
      qb.andWhere('deliveryNote.saleOrderId = :saleOrderId', {
        saleOrderId: options.saleOrderId,
      });
    }
    if (options.status) {
      qb.andWhere('deliveryNote.status = :status', { status: options.status });
    }
    if (options.search?.trim()) {
      const search = `%${options.search.trim()}%`;
      qb.andWhere(
        new Brackets((sub) => {
          sub
            .where('deliveryNote.deliveryNoteNumber ILIKE :search', { search })
            .orWhere('customer.name ILIKE :search', { search })
            .orWhere('customer.code ILIKE :search', { search })
            .orWhere('saleOrder.orderNumber ILIKE :search', { search });
        }),
      );
    }

    const [[deliveryNotes, total], analytics] = await Promise.all([
      qb
        .orderBy('deliveryNote.deliveryNoteDate', 'DESC')
        .skip(skip)
        .take(limit)
        .getManyAndCount(),
      this.listAnalyticsService.getDocumentAnalytics(
        tenantDb,
        scopedBusinessId,
        ListAnalyticsModule.DELIVERY_NOTE,
      ),
    ]);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'DELIVERY_NOTE_LISTED',
      description: 'Delivery notes listed',
      metadata: { total, page, limit },
    });

    return {
      data: deliveryNotes.map((deliveryNote) =>
        this.mapDeliveryNote(deliveryNote),
      ),
      meta: { total, page, limit },
      analytics,
    };
  }

  async view(
    tenantDb: DataSource,
    businessId: string | undefined,
    deliveryNoteId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const deliveryNote = await this.findDeliveryNoteForBusiness(
      tenantDb,
      scopedBusinessId,
      deliveryNoteId,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'DELIVERY_NOTE_VIEWED',
      description: `Delivery note ${deliveryNote.deliveryNoteNumber} viewed`,
      metadata: { deliveryNoteId: deliveryNote.id },
    });

    return { data: this.mapDeliveryNote(deliveryNote) };
  }

  async generatePdf(
    tenantDb: DataSource,
    businessId: string | undefined,
    deliveryNoteId: string,
    actorUserId: string,
    tenantId?: string,
    clientIp?: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const [deliveryNote, business, settings] = await Promise.all([
      this.findDeliveryNoteForBusiness(tenantDb, scopedBusinessId, deliveryNoteId),
      tenantDb.getRepository(Business).findOne({
        where: { id: scopedBusinessId, deletedAt: IsNull() },
      }),
      tenantDb.getRepository(BusinessSettings).findOne({
        where: { businessId: scopedBusinessId },
        select: { warrantyEnabled: true },
      }),
    ]);
    if (!business) throw new NotFoundException('Business not found');

    const logoDataUri = await this.pdfLogoService.fetchLogoDataUri(business.logo);
    const note = this.mapDeliveryNote(deliveryNote);
    const warrantyEnabled = settings?.warrantyEnabled === true;
    const templateNote = {
      ...note,
      items: note.items.map((item) => {
        const warranty = warrantyEnabled ? item.warranty : null;
        return {
          ...item,
          warranty,
          product_name: item.service?.name || item.product?.name || '',
          specification: item.productFlavour?.flavour?.name || '',
          measurement_unit: item.uom?.name || '',
          quantity: item.deliveredQuantity,
          ...getWarrantyPrintFields(warranty),
        };
      }),
    };
    const companyInfo = {
      name: business.name,
      legalName: business.legalName,
      address: business.address,
      mobile: business.phone,
      supportPhone: business.customerSupportNumber,
      currency: business.currency,
      logo: logoDataUri,
    };
    let html: string;
    try {
      html = await this.documentTemplateRendererService.render(
        tenantDb,
        scopedBusinessId,
        DocumentTemplateDocumentType.DELIVERY_NOTE,
        { deliveryNote: templateNote, companyInfo, warrantyEnabled },
        tenantId,
        clientIp,
        actorUserId,
      );
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
      const theme = await this.printThemeService.resolveForTenant(tenantId);
      html = buildDeliveryNotePdfHtml(templateNote, business, logoDataUri, new Date(), theme);
    }
    const buffer = await this.pdfRendererService.renderHtmlToPdf({ html, enforceSinglePage: false });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'DELIVERY_NOTE_PDF_DOWNLOADED',
      description: `Delivery note ${deliveryNote.deliveryNoteNumber} PDF downloaded`,
      metadata: { deliveryNoteId: deliveryNote.id },
    });
    return { buffer, filename: `Delivery-Note-${safePdfFilenamePart(deliveryNote.deliveryNoteNumber)}.pdf` };
  }

  async approve(
    tenantDb: DataSource,
    businessId: string | undefined,
    deliveryNoteId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const deliveryNote = await this.findDeliveryNoteForBusiness(
      tenantDb,
      scopedBusinessId,
      deliveryNoteId,
    );

    if (deliveryNote.status === DeliveryNoteStatus.APPROVED) {
      return {
        data: this.mapDeliveryNote(deliveryNote),
        message: 'Delivery note is already approved',
      };
    }

    const customer = await this.assertCustomerForApproval(
      tenantDb,
      scopedBusinessId,
      deliveryNote.customerId,
    );

    const approved = await tenantDb.transaction(async (manager) =>
      this.executeDeliveryNoteApproval(
        manager,
        scopedBusinessId,
        deliveryNote,
        customer,
      ),
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'DELIVERY_NOTE_APPROVED',
      description: `Delivery note ${approved.deliveryNoteNumber} approved - stock issued, customer receivable debited`,
      metadata: {
        deliveryNoteId: approved.id,
        totalAmount: approved.totalAmount,
      },
    });

    return { data: this.mapDeliveryNote(approved) };
  }

  async reject(
    tenantDb: DataSource,
    businessId: string | undefined,
    deliveryNoteId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const deliveryNote = await this.findDeliveryNoteForBusiness(
      tenantDb,
      scopedBusinessId,
      deliveryNoteId,
    );
    this.assertPendingStatus(deliveryNote);

    deliveryNote.status = DeliveryNoteStatus.REJECTED;
    const rejected = await tenantDb.getRepository(DeliveryNote).save(deliveryNote);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'DELIVERY_NOTE_REJECTED',
      description: `Delivery note ${rejected.deliveryNoteNumber} rejected`,
      metadata: { deliveryNoteId: rejected.id },
    });

    return {
      message: 'Delivery note rejected',
      data: {
        id: rejected.id,
        deliveryNoteNumber: rejected.deliveryNoteNumber,
      },
    };
  }

  async edit(
    tenantDb: DataSource,
    businessId: string | undefined,
    deliveryNoteId: string,
    dto: UpdateDeliveryNoteDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const deliveryNote = await this.findDeliveryNoteForBusiness(
      tenantDb,
      scopedBusinessId,
      deliveryNoteId,
    );
    this.assertPendingStatus(deliveryNote);

    const order = await this.findApprovedSaleOrder(
      tenantDb,
      scopedBusinessId,
      deliveryNote.saleOrderId,
    );

    const taxPercentage = this.roundAmount(
      dto.taxPercentage ?? Number(order.taxPercentage),
    );

    const updated = await tenantDb.transaction(async (manager) => {
      const deliveryNoteRepo = manager.getRepository(DeliveryNote);

      if (dto.deliveryNoteNumber !== undefined) {
        const nextNumber = dto.deliveryNoteNumber.trim();
        if (!nextNumber) {
          throw new BadRequestException('Delivery note number cannot be empty');
        }
        if (nextNumber !== deliveryNote.deliveryNoteNumber) {
          const taken = await deliveryNoteRepo.findOne({
            where: { deliveryNoteNumber: nextNumber },
          });
          if (taken) {
            throw new ConflictException(
              'Delivery note with this number already exists',
            );
          }
          deliveryNote.deliveryNoteNumber = nextNumber;
        }
      }

      if (dto.deliveryNoteDate !== undefined) {
        deliveryNote.deliveryNoteDate = new Date(dto.deliveryNoteDate);
      }
      if (dto.notes !== undefined) {
        deliveryNote.notes = dto.notes?.trim() || null;
      }
      if (dto.deliveryCost !== undefined) {
        deliveryNote.deliveryCost = dto.deliveryCost;
      }

      let resolvedLines: ResolvedDeliveryNoteLine[] | null = null;

      if (dto.items !== undefined) {
        const priorDelivered = await this.getApprovedDeliveredBySaleOrderItem(
          manager,
          order.id,
          deliveryNote.id,
        );
        const previousItems = await manager.getRepository(DeliveryNoteItem).find({
          where: { deliveryNoteId: deliveryNote.id },
        });
        const previousWarrantyBySoItemId = new Map(
          previousItems.map((item) => [
            item.saleOrderItemId,
            item.warranty ?? null,
          ]),
        );
        resolvedLines = this.resolveUpdateLines(
          order,
          dto.items,
          priorDelivered,
          taxPercentage,
        );
        for (const line of resolvedLines) {
          const dtoItem = dto.items.find(
            (item) => item.saleOrderItemId === line.saleOrderItemId,
          );
          if (
            dtoItem?.warranty === undefined &&
            previousWarrantyBySoItemId.has(line.saleOrderItemId)
          ) {
            line.warranty =
              previousWarrantyBySoItemId.get(line.saleOrderItemId) ?? null;
          }
        }

        await manager
          .getRepository(DeliveryNoteItem)
          .delete({ deliveryNoteId: deliveryNote.id });
        await manager
          .getRepository(DeliveryNoteItem)
          .save(
            this.buildItemEntities(manager, deliveryNote.id, resolvedLines),
          );
      } else {
        const existingItems = await manager.getRepository(DeliveryNoteItem).find({
          where: { deliveryNoteId: deliveryNote.id },
        });
        resolvedLines = existingItems.map((item) => ({
          saleOrderItemId: item.saleOrderItemId,
          itemType: item.itemType ?? SaleItemType.PRODUCT,
          serviceId: item.serviceId ?? null,
          warehouseId: item.warehouseId,
          productId: item.productId,
          uomId: item.uomId,
          productFlavourId: item.productFlavourId,
          orderedQuantity: item.orderedQuantity,
          deliveredQuantity: item.deliveredQuantity,
          saleUnitPrice: Number(item.saleUnitPrice),
          discountPercentage: Number(item.discountPercentage),
          discountAmount: Number(item.discountAmount),
          taxPercentage: Number(item.taxPercentage),
          taxAmount: Number(item.taxAmount),
          totalAmount: Number(item.totalAmount),
          warranty: item.warranty ?? null,
        }));
      }

      const totals = this.computeDeliveryNoteTotals(resolvedLines, {
        deliveryCost: deliveryNote.deliveryCost,
        taxPercentage,
        discountPercentage:
          dto.discountPercentage ?? Number(order.discountPercentage),
        headerDiscountAmount: this.headerDiscountFromSaleOrder(
          order,
          this.lineBaseFromResolvedLines(resolvedLines),
        ),
      });

      await deliveryNoteRepo.update(deliveryNote.id, {
        deliveryNoteNumber: deliveryNote.deliveryNoteNumber,
        deliveryNoteDate: deliveryNote.deliveryNoteDate,
        notes: deliveryNote.notes,
        deliveryCost: deliveryNote.deliveryCost,
        totalTaxAmount: totals.totalTaxAmount,
        totalDiscountAmount: totals.totalDiscountAmount,
        totalAmount: totals.totalAmount,
      });

      return deliveryNoteRepo.findOneOrFail({
        where: { id: deliveryNote.id },
        relations: this.deliveryNoteRelations(),
      });
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'DELIVERY_NOTE_UPDATED',
      description: `Delivery note ${updated.deliveryNoteNumber} updated`,
      metadata: { deliveryNoteId: updated.id },
    });

    return { data: this.mapDeliveryNote(updated) };
  }

  /**
   * Syncs all delivery notes for an approved sale order after a financial edit.
   * Does not post stock movements; updates approved DN ledger entries and invoices.
   */
  async cascadeFromSaleOrder(
    manager: EntityManager,
    businessId: string,
    order: SaleOrder,
    customer: Party,
  ): Promise<void> {
    const soItems = order.items ?? [];
    const soItemById = new Map(soItems.map((item) => [item.id, item]));

    const deliveryNotes = await manager
      .getRepository(DeliveryNote)
      .createQueryBuilder('dn')
      .leftJoinAndSelect('dn.items', 'items')
      .where('dn.saleOrderId = :saleOrderId', { saleOrderId: order.id })
      .getMany();

    const soOrderTotal = Number(order.orderTotal);
    const soDocumentTotal = Number(order.totalAmount);
    const soTaxAmount = Number(order.taxAmount);
    const soDeliveryCost = Number(order.deliveryCost ?? 0);
    const soHeaderDiscount = Number(order.discountAmount);
    const ledgerBusinessId = order.businessId ?? businessId;

    const dnLineTotals: Array<{ dnId: string; linesSum: number }> = [];

    for (const deliveryNote of deliveryNotes) {
      const resolvedLines: ResolvedDeliveryNoteLine[] = [];

      for (const dnItem of deliveryNote.items ?? []) {
        const orderItem = soItemById.get(dnItem.saleOrderItemId);
        if (!orderItem) {
          throw new BadRequestException(
            `Delivery note line ${dnItem.id} has no matching sale order item`,
          );
        }

        resolvedLines.push(
          this.buildDnLineFromSaleOrderItem(
            orderItem,
            Number(dnItem.deliveredQuantity),
          ),
        );
      }

      const linesSum = this.roundAmount(
        resolvedLines.reduce((sum, line) => sum + line.totalAmount, 0),
      );
      dnLineTotals.push({ dnId: deliveryNote.id, linesSum });

      const itemRepo = manager.getRepository(DeliveryNoteItem);
      for (let index = 0; index < (deliveryNote.items ?? []).length; index += 1) {
        const dnItem = deliveryNote.items![index];
        const line = resolvedLines[index];
        await itemRepo.update(dnItem.id, {
          orderedQuantity: line.orderedQuantity,
          deliveredQuantity: line.deliveredQuantity,
          saleUnitPrice: line.saleUnitPrice,
          discountPercentage: line.discountPercentage,
          discountAmount: line.discountAmount,
          taxPercentage: line.taxPercentage,
          taxAmount: line.taxAmount,
          totalAmount: line.totalAmount,
          warranty: line.warranty,
        });
      }
    }

    for (const deliveryNote of deliveryNotes) {
      const linesSum =
        dnLineTotals.find((row) => row.dnId === deliveryNote.id)?.linesSum ?? 0;
      const share =
        deliveryNotes.length === 1
          ? 1
          : soOrderTotal > 0
            ? linesSum / soOrderTotal
            : 0;

      const lineDiscountSum = this.roundAmount(
        (deliveryNote.items ?? []).reduce((sum, item) => {
          const orderItem = soItemById.get(item.saleOrderItemId);
          if (!orderItem) {
            return sum;
          }
          const orderQty = Number(orderItem.quantity);
          const ratio =
            orderQty > 0 ? Number(item.deliveredQuantity) / orderQty : 0;
          return sum + Number(orderItem.discountAmount) * ratio;
        }, 0),
      );

      const headerTotals = {
        deliveryNoteDate: order.orderDate,
        deliveryCost: this.roundAmount(soDeliveryCost * share),
        totalTaxAmount: this.roundAmount(soTaxAmount * share),
        totalDiscountAmount: this.roundAmount(
          soHeaderDiscount * share + lineDiscountSum,
        ),
        totalAmount: this.roundAmount(soDocumentTotal * share),
      };

      await manager.getRepository(DeliveryNote).update(deliveryNote.id, headerTotals);
      Object.assign(deliveryNote, headerTotals);

      const isApproved =
        String(deliveryNote.status) === DeliveryNoteStatus.APPROVED;

      if (!isApproved) {
        continue;
      }

      if (!customer.receivableAccountId) {
        throw new BadRequestException(
          'Customer receivable account is required to update approved delivery note ledger',
        );
      }

      const { salesRevenue, cogs, inventory } =
        await this.resolveSaleLedgerAccounts(manager, ledgerBusinessId);
      const description = this.deliveryNoteLedgerDescription(order.orderNumber);
      const cogsAmount = this.roundAmount(
        (deliveryNote.items ?? []).reduce((sum, item) => {
          const orderItem = soItemById.get(item.saleOrderItemId);
          const qty = Number(item.deliveredQuantity ?? 0);
          // COGS applies to PRODUCT lines only.
          if (!orderItem || qty <= 0 || !isProductSaleItem(orderItem)) {
            return sum;
          }
          return sum + qty * Number(orderItem.purchaseUnitPrice ?? 0);
        }, 0),
      );

      // Replace prior DN ledger with full sale journal (AR/Revenue + COGS/Inventory).
      await this.transactionService.deleteLedgerEntriesByReference(manager, {
        businessId: ledgerBusinessId,
        referenceType: AccountTransactionReferenceType.DELIVERY_NOTE,
        referenceId: deliveryNote.id,
      });

      await this.transactionService.postJournal(manager, {
        businessId: ledgerBusinessId,
        referenceType: AccountTransactionReferenceType.DELIVERY_NOTE,
        referenceId: deliveryNote.id,
        partyId: customer.id,
        transactionDate: order.orderDate,
        description,
        lines: this.buildSaleJournalLines({
          receivableAccountId: customer.receivableAccountId,
          salesRevenueAccountId: salesRevenue.id,
          cogsAccountId: cogs.id,
          inventoryAccountId: inventory.id,
          saleAmount: headerTotals.totalAmount,
          cogsAmount,
          description,
        }),
      });

      deliveryNote.items = await manager.getRepository(DeliveryNoteItem).find({
        where: { deliveryNoteId: deliveryNote.id },
      });

      await this.saleInvoiceService.syncFromDeliveryNote(manager, deliveryNote);
    }
  }
}
