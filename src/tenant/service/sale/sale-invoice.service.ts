import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Brackets, DataSource, EntityManager, IsNull } from 'typeorm';
import { DocumentTemplateDocumentType } from 'src/master-db/entities/document-template-item.entity';
import {
  DeliveryNote,
  DeliveryNoteItem,
  DeliveryNoteStatus,
} from 'src/tenant-db/entities/delivery-note.entity';
import {
  SaleInvoice,
  SaleInvoiceItem,
} from 'src/tenant-db/entities/sale-invoice.entity';
import {
  AccountTransactionReferenceType,
  Transaction,
} from 'src/tenant-db/entities/transaction.entity';
import {
  SaleItemType,
  isServiceSaleItem,
} from 'src/tenant-db/entities/sale-item-type';
import { ActivityLogService } from '../activity-log.service';
import {
  ListAnalyticsModule,
  ListAnalyticsService,
} from '../list-analytics.service';
import { MasterGeoHelperService } from '../master-geo-helper.service';
import {
  buildPublicDocumentViewUrl,
  PdfLogoService,
  PdfRendererService,
  safePdfFilenamePart,
} from 'src/common/pdf';
import { Business } from 'src/tenant-db/entities/business.entity';
import {
  endOfDay,
  parseDateRange,
  startOfDay,
} from '../report/report-query.helper';
import { DocumentTemplateRendererService } from '../document-template-renderer.service';
import { getWarrantyPrintFields } from '../../utils/normalize-warranty';

const INVOICE_NUMBER_PREFIX = 'SI';

type CustomerGeoNames = {
  countryName: string | null;
  stateName: string | null;
  cityName: string | null;
};

type CustomerBalanceSnapshot = {
  previousBalance: number;
  currentBalance: number;
};

@Injectable()
export class SaleInvoiceService {
  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly masterGeoHelperService: MasterGeoHelperService,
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

  private formatDocumentTemplateDate(value: Date | string | null | undefined): string {
    if (!value) return '';

    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);

    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Karachi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const values = Object.fromEntries(
      parts.map(({ type, value: partValue }) => [type, partValue]),
    );
    return `${values.month}/${values.day}/${values.year}`;
  }

  private invoiceRelations() {
    return {
      deliveryNote: true,
      saleOrder: true,
      customer: true,
      items: {
        product: true,
        service: true,
        uom: true,
        productFlavour: { flavour: true },
        warehouse: true,
      },
    } as const;
  }

  private async generateInvoiceNumber(
    manager: EntityManager,
  ): Promise<string> {
    const last = await manager
      .getRepository(SaleInvoice)
      .createQueryBuilder('invoice')
      .where('invoice.invoiceNumber LIKE :prefix', {
        prefix: `${INVOICE_NUMBER_PREFIX}-%`,
      })
      .orderBy('invoice.invoiceNumber', 'DESC')
      .getOne();

    let next = 1;
    if (last) {
      const suffix = last.invoiceNumber.replace(
        `${INVOICE_NUMBER_PREFIX}-`,
        '',
      );
      next = (parseInt(suffix, 10) || 0) + 1;
    }

    return `${INVOICE_NUMBER_PREFIX}-${String(next).padStart(5, '0')}`;
  }

  private roundAmount(value: number): number {
    return Math.round(value * 100) / 100;
  }

  private mapCustomer(
    invoice: SaleInvoice,
    options?: {
      customerGeoNames?: CustomerGeoNames;
      customerBalance?: CustomerBalanceSnapshot | null;
    },
  ) {
    if (!invoice.customer) {
      return null;
    }

    return {
      id: invoice.customer.id,
      code: invoice.customer.code,
      name: invoice.customer.name,
      address: invoice.customer.address,
      email: invoice.customer.email,
      phone: invoice.customer.phone,
      countryId: invoice.customer.countryId,
      stateId: invoice.customer.stateId,
      cityId: invoice.customer.cityId,
      countryName: options?.customerGeoNames?.countryName ?? null,
      stateName: options?.customerGeoNames?.stateName ?? null,
      cityName: options?.customerGeoNames?.cityName ?? null,
      previousBalance: options?.customerBalance?.previousBalance ?? null,
      currentBalance: options?.customerBalance?.currentBalance ?? null,
    };
  }

  private async getCustomerGeoNames(
    invoice: SaleInvoice,
  ): Promise<CustomerGeoNames> {
    const customer = invoice.customer;
    const [countryName, stateName, cityName] = await Promise.all([
      this.masterGeoHelperService.getCountryNameById(customer?.countryId),
      this.masterGeoHelperService.getStateNameById(customer?.stateId),
      this.masterGeoHelperService.getCityNameById(customer?.cityId),
    ]);

    return { countryName, stateName, cityName };
  }

  private async getCustomerBalanceSnapshot(
    tenantDb: DataSource,
    businessId: string,
    invoice: SaleInvoice,
  ): Promise<CustomerBalanceSnapshot | null> {
    if (!invoice.customer?.receivableAccountId) {
      return null;
    }

    const transaction = await tenantDb.getRepository(Transaction).findOne({
      where: {
        businessId,
        chartOfAccountId: invoice.customer.receivableAccountId,
        referenceType: AccountTransactionReferenceType.DELIVERY_NOTE,
        referenceId: invoice.deliveryNoteId,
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

    if (!transaction) {
      return null;
    }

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

  /** Matches DN lines to invoice lines: itemType + serviceId for services, product keys otherwise. */
  private invoiceLineKey(line: {
    itemType?: SaleItemType | null;
    serviceId?: string | null;
    productId?: string | null;
    uomId?: string | null;
    productFlavourId?: string | null;
    warehouseId?: string | null;
  }): string {
    if (isServiceSaleItem(line)) {
      return `${SaleItemType.SERVICE}:${line.serviceId ?? ''}`;
    }
    return `${SaleItemType.PRODUCT}:${line.productId ?? ''}:${line.uomId ?? ''}:${line.productFlavourId ?? ''}:${line.warehouseId ?? ''}`;
  }

  private mapSaleInvoice(
    invoice: SaleInvoice,
    options?: {
      customerGeoNames?: CustomerGeoNames;
      customerBalance?: CustomerBalanceSnapshot | null;
    },
  ) {
    const customer = this.mapCustomer(invoice, options);
    const items = (invoice.items ?? []).map((item) => ({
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
      customerId: invoice.customerId,
      customer,
      uomId: item.uomId,
      uom: item.uom ? { id: item.uom.id, name: item.uom.name } : null,
      quantity: item.quantity,
      saleUnitPrice: item.saleUnitPrice,
      discountPercentage: item.discountPercentage,
      discountAmount: item.discountAmount,
      taxPercentage: item.taxPercentage,
      taxAmount: item.taxAmount,
      totalAmount: item.totalAmount,
      warranty: item.warranty ?? null,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    }));

    return {
      id: invoice.id,
      businessId: invoice.businessId,
      deliveryNoteId: invoice.deliveryNoteId,
      deliveryNote: invoice.deliveryNote
        ? {
            id: invoice.deliveryNote.id,
            deliveryNoteNumber: invoice.deliveryNote.deliveryNoteNumber,
            deliveryNoteDate: invoice.deliveryNote.deliveryNoteDate,
            status: invoice.deliveryNote.status,
            deliveryCost: Number(invoice.deliveryNote.deliveryCost ?? 0),
          }
        : null,
      customerId: invoice.customerId,
      customer,
      customerBalance: options?.customerBalance ?? null,
      saleOrderId: invoice.saleOrderId,
      saleOrder: invoice.saleOrder
        ? {
            id: invoice.saleOrder.id,
            orderNumber: invoice.saleOrder.orderNumber,
            deliveryCost: Number(invoice.saleOrder.deliveryCost ?? 0),
          }
        : null,
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: invoice.invoiceDate,
      deliveryCost: Number(
        invoice.deliveryNote?.deliveryCost ??
          invoice.saleOrder?.deliveryCost ??
          0,
      ),
      totalTaxAmount: invoice.totalTaxAmount,
      totalDiscountAmount: invoice.totalDiscountAmount,
      totalAmount: invoice.totalAmount,
      items,
      createdAt: invoice.createdAt,
      updatedAt: invoice.updatedAt,
    };
  }

  /**
   * Creates a sale invoice from an approved delivery note. Idempotent per delivery note.
   * Called from DeliveryNoteService on approval (must run inside the same transaction).
   */
  async createFromDeliveryNote(
    manager: EntityManager,
    deliveryNote: DeliveryNote,
  ): Promise<SaleInvoice> {
    if (deliveryNote.status !== DeliveryNoteStatus.APPROVED) {
      throw new BadRequestException(
        'Sale invoice can only be created from an approved delivery note',
      );
    }

    const invoiceRepo = manager.getRepository(SaleInvoice);
    const existing = await invoiceRepo.findOne({
      where: { deliveryNoteId: deliveryNote.id, deletedAt: IsNull() },
      relations: this.invoiceRelations(),
    });
    if (existing) {
      return existing;
    }

    const items = deliveryNote.items ?? [];
    if (!items.length) {
      throw new BadRequestException(
        'Delivery note must have items to create a sale invoice',
      );
    }

    const invoiceNumber = await this.generateInvoiceNumber(manager);
    const invoice = await invoiceRepo.save(
      invoiceRepo.create({
        businessId: deliveryNote.businessId,
        deliveryNoteId: deliveryNote.id,
        saleOrderId: deliveryNote.saleOrderId,
        customerId: deliveryNote.customerId,
        invoiceNumber,
        invoiceDate: deliveryNote.deliveryNoteDate,
        totalTaxAmount: deliveryNote.totalTaxAmount,
        totalDiscountAmount: deliveryNote.totalDiscountAmount,
        totalAmount: deliveryNote.totalAmount,
      }),
    );

    const itemRepo = manager.getRepository(SaleInvoiceItem);
    await itemRepo.save(
      items
        .filter((line) => line.deliveredQuantity > 0)
        .map((line) =>
          itemRepo.create({
            saleInvoiceId: invoice.id,
            itemType: line.itemType ?? SaleItemType.PRODUCT,
            serviceId: line.serviceId ?? null,
            warehouseId: line.warehouseId,
            productId: line.productId,
            uomId: line.uomId,
            productFlavourId: line.productFlavourId ?? null,
            quantity: line.deliveredQuantity,
            saleUnitPrice: line.saleUnitPrice,
            discountPercentage: line.discountPercentage,
            discountAmount: line.discountAmount,
            taxPercentage: line.taxPercentage,
            taxAmount: line.taxAmount,
            totalAmount: line.totalAmount,
            warranty: line.warranty ?? null,
          }),
        ),
    );

    return invoiceRepo.findOneOrFail({
      where: { id: invoice.id },
      relations: this.invoiceRelations(),
    });
  }

  /**
   * Updates an existing sale invoice from an approved delivery note after SO financial edit.
   */
  async syncFromDeliveryNote(
    manager: EntityManager,
    deliveryNote: DeliveryNote,
  ): Promise<SaleInvoice | null> {
    if (deliveryNote.status !== DeliveryNoteStatus.APPROVED) {
      return null;
    }

    const invoiceRepo = manager.getRepository(SaleInvoice);
    const invoice = await invoiceRepo.findOne({
      where: { deliveryNoteId: deliveryNote.id, deletedAt: IsNull() },
      relations: { items: true },
    });

    if (!invoice) {
      return null;
    }

    const freshDnItems = await manager.getRepository(DeliveryNoteItem).find({
      where: { deliveryNoteId: deliveryNote.id },
    });
    const dnItems = freshDnItems.filter(
      (line) => Number(line.deliveredQuantity) > 0,
    );
    const dnItemByKey = new Map(
      dnItems.map((line) => [this.invoiceLineKey(line), line]),
    );

    await invoiceRepo.update(invoice.id, {
      invoiceDate: deliveryNote.deliveryNoteDate,
      totalTaxAmount: Number(deliveryNote.totalTaxAmount),
      totalDiscountAmount: Number(deliveryNote.totalDiscountAmount),
      totalAmount: Number(deliveryNote.totalAmount),
    });

    const itemRepo = manager.getRepository(SaleInvoiceItem);
    for (const invoiceItem of invoice.items ?? []) {
      const key = this.invoiceLineKey(invoiceItem);
      const dnLine = dnItemByKey.get(key);
      if (!dnLine) {
        continue;
      }

      await itemRepo.update(invoiceItem.id, {
        productFlavourId: dnLine.productFlavourId,
        quantity: dnLine.deliveredQuantity,
        saleUnitPrice: Number(dnLine.saleUnitPrice),
        discountPercentage: Number(dnLine.discountPercentage),
        discountAmount: Number(dnLine.discountAmount),
        taxPercentage: Number(dnLine.taxPercentage),
        taxAmount: Number(dnLine.taxAmount),
        totalAmount: Number(dnLine.totalAmount),
        warranty: dnLine.warranty ?? null,
      });
    }

    return invoiceRepo.findOneOrFail({
      where: { id: invoice.id },
      relations: this.invoiceRelations(),
    });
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
      deliveryNoteId?: string;
      saleOrderId?: string;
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
      .getRepository(SaleInvoice)
      .createQueryBuilder('invoice')
      .leftJoinAndSelect('invoice.deliveryNote', 'deliveryNote')
      .leftJoinAndSelect('invoice.saleOrder', 'saleOrder')
      .leftJoinAndSelect('invoice.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .leftJoinAndSelect('items.service', 'service')
      .leftJoinAndSelect('items.productFlavour', 'productFlavour')
      .leftJoinAndSelect('productFlavour.flavour', 'flavour')
      .leftJoinAndSelect('items.uom', 'uom')
      .leftJoinAndSelect('invoice.customer', 'customer')
      .where('invoice.businessId = :businessId', {
        businessId: scopedBusinessId,
      })
      .andWhere('invoice.deletedAt IS NULL');

    if (options.customerId) {
      qb.andWhere('invoice.customerId = :customerId', {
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
          SELECT 1 FROM sale_invoice_items sii
          WHERE sii."saleInvoiceId" = invoice.id
            AND sii."warehouseId" = :warehouseId
            AND sii."deletedAt" IS NULL
        )`,
        { warehouseId: options.warehouseId },
      );
    }
    if (options.deliveryNoteId) {
      qb.andWhere('invoice.deliveryNoteId = :deliveryNoteId', {
        deliveryNoteId: options.deliveryNoteId,
      });
    }
    if (options.saleOrderId) {
      qb.andWhere('invoice.saleOrderId = :saleOrderId', {
        saleOrderId: options.saleOrderId,
      });
    }
    if (parsedStartDate) {
      qb.andWhere('invoice.invoiceDate >= :startDate', {
        startDate: startOfDay(parsedStartDate),
      });
    }
    if (parsedEndDate) {
      qb.andWhere('invoice.invoiceDate <= :endDate', {
        endDate: endOfDay(parsedEndDate),
      });
    }

    if (options.search?.trim()) {
      const search = `%${options.search.trim()}%`;
      qb.andWhere(
        new Brackets((sub) => {
          sub
            .where('invoice.invoiceNumber ILIKE :search', { search })
            .orWhere('deliveryNote.deliveryNoteNumber ILIKE :search', {
              search,
            })
            .orWhere('saleOrder.orderNumber ILIKE :search', { search })
            .orWhere('customer.name ILIKE :search', { search })
            .orWhere('customer.code ILIKE :search', { search });
        }),
      );
    }

    const [[invoices, total], analytics] = await Promise.all([
      qb
        .orderBy('invoice.invoiceDate', 'DESC')
        .skip(skip)
        .take(limit)
        .getManyAndCount(),
      this.listAnalyticsService.getDocumentAnalytics(
        tenantDb,
        scopedBusinessId,
        ListAnalyticsModule.SALE_INVOICE,
      ),
    ]);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_INVOICE_LISTED',
      description: 'Sale invoices listed',
      metadata: { total, page, limit },
    });

    return {
      data: invoices.map((invoice) => this.mapSaleInvoice(invoice)),
      meta: { total, page, limit },
      analytics,
    };
  }

  async view(
    tenantDb: DataSource,
    businessId: string | undefined,
    invoiceId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const invoice = await tenantDb
      .getRepository(SaleInvoice)
      .createQueryBuilder('invoice')
      .leftJoinAndSelect('invoice.deliveryNote', 'deliveryNote')
      .leftJoinAndSelect('invoice.saleOrder', 'saleOrder')
      .leftJoinAndSelect('invoice.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .leftJoinAndSelect('items.service', 'service')
      .leftJoinAndSelect('items.productFlavour', 'productFlavour')
      .leftJoinAndSelect('productFlavour.flavour', 'flavour')
      .leftJoinAndSelect('items.uom', 'uom')
      .leftJoinAndSelect('invoice.customer', 'customer')
      .where('invoice.id = :invoiceId', { invoiceId })
      .andWhere('invoice.businessId = :businessId', {
        businessId: scopedBusinessId,
      })
      .andWhere('invoice.deletedAt IS NULL')
      .getOne();

    if (!invoice) {
      throw new NotFoundException('Sale invoice not found');
    }

    const [customerGeoNames, customerBalance] = await Promise.all([
      this.getCustomerGeoNames(invoice),
      this.getCustomerBalanceSnapshot(tenantDb, scopedBusinessId, invoice),
    ]);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_INVOICE_VIEWED',
      description: `Sale invoice ${invoice.invoiceNumber} viewed`,
      metadata: { saleInvoiceId: invoice.id },
    });

    return {
      data: this.mapSaleInvoice(invoice, {
        customerGeoNames,
        customerBalance,
      }),
    };
  }

  async generatePdf(
    tenantDb: DataSource,
    businessId: string | undefined,
    invoiceId: string,
    actorUserId: string,
    showBalanceDetails = true,
    tenantId?: string,
    clientIp?: string,
    tenantName?: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const invoice = await tenantDb
      .getRepository(SaleInvoice)
      .createQueryBuilder('invoice')
      .leftJoinAndSelect('invoice.deliveryNote', 'deliveryNote')
      .leftJoinAndSelect('invoice.saleOrder', 'saleOrder')
      .leftJoinAndSelect('invoice.items', 'items')
      .leftJoinAndSelect('items.product', 'product')
      .leftJoinAndSelect('items.service', 'service')
      .leftJoinAndSelect('items.productFlavour', 'productFlavour')
      .leftJoinAndSelect('productFlavour.flavour', 'flavour')
      .leftJoinAndSelect('items.uom', 'uom')
      .leftJoinAndSelect('items.warehouse', 'warehouse')
      .leftJoinAndSelect('invoice.customer', 'customer')
      .where('invoice.id = :invoiceId', { invoiceId })
      .andWhere('invoice.businessId = :businessId', {
        businessId: scopedBusinessId,
      })
      .andWhere('invoice.deletedAt IS NULL')
      .getOne();

    if (!invoice) {
      throw new NotFoundException('Sale invoice not found');
    }

    const [
      customerGeoNames,
      customerBalance,
      business,
    ] = await Promise.all([
      this.getCustomerGeoNames(invoice),
      this.getCustomerBalanceSnapshot(tenantDb, scopedBusinessId, invoice),
      tenantDb.getRepository(Business).findOne({
        where: { id: scopedBusinessId },
      }),
    ]);

    if (!business) {
      throw new NotFoundException('Business not found');
    }

    const mappedInvoice = this.mapSaleInvoice(invoice, {
      customerGeoNames,
      customerBalance,
    });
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
    // Stored totalDiscountAmount is header-only; print templates expect header + line discounts.
    const lineDiscountTotal = this.roundAmount(
      (mappedInvoice.items ?? []).reduce(
        (sum, item) => sum + Number(item.discountAmount ?? 0),
        0,
      ),
    );
    const totalDiscountForTemplate = this.roundAmount(
      Number(mappedInvoice.totalDiscountAmount ?? 0) + lineDiscountTotal,
    );
    const templateInvoice = {
      ...mappedInvoice,
      customer: mappedInvoice.customer
        ? { ...mappedInvoice.customer, ...hiddenBalanceFields }
        : mappedInvoice.customer,
      customerBalance: mappedInvoice.customerBalance
        ? { ...mappedInvoice.customerBalance, ...hiddenBalanceFields }
        : mappedInvoice.customerBalance,
      ...hiddenBalanceFields,
      invoice_no: mappedInvoice.invoiceNumber,
      invoice_date: this.formatDocumentTemplateDate(mappedInvoice.invoiceDate),
      vendor_code: mappedInvoice.customer?.code ?? '',
      vendor_name: mappedInvoice.customer?.name ?? '',
      vendor_address: mappedInvoice.customer?.address ?? '',
      vendor_city: mappedInvoice.customer?.cityName ?? '',
      total: mappedInvoice.totalAmount,
      total_tax: mappedInvoice.totalTaxAmount,
      totalDiscountAmount: totalDiscountForTemplate,
      total_discount: totalDiscountForTemplate,
      delivery_cost: mappedInvoice.deliveryCost,
      previous_balance: showBalanceDetails
        ? mappedInvoice.customerBalance?.previousBalance ?? 0
        : '',
      current_balance: showBalanceDetails
        ? mappedInvoice.customerBalance?.currentBalance ?? 0
        : '',
      this_bill: showBalanceDetails ? mappedInvoice.totalAmount : '',
      items: mappedInvoice.items.map((item) => {
        const quantity = Number(item.quantity ?? 0);
        const unitPrice = Number(item.saleUnitPrice ?? 0);
        const discountPercentage = Number(item.discountPercentage ?? 0);
        const discountAmount = Number(item.discountAmount ?? 0);
        const hasDiscountAmount =
          item.discountAmount !== null && item.discountAmount !== undefined;
        const discountedUnitPrice =
          quantity > 0 && hasDiscountAmount
            ? Math.max(0, unitPrice - discountAmount / quantity)
            : Math.max(0, unitPrice * (1 - discountPercentage / 100));

        return {
          ...item,
          ...getWarrantyPrintFields(item.warranty),
          product_id:
            item.service?.code ||
            item.product?.skuCode ||
            item.productId ||
            item.product?.id ||
            item.serviceId ||
            '',
          product_name: item.service?.name || item.product?.name || '',
          product: {
            ...item.product,
            id:
              item.service?.code ||
              item.product?.skuCode ||
              item.productId ||
              item.serviceId ||
              '',
            title: item.service?.name || item.product?.name || '',
          },
          measurement_unit: item.uom?.name || '',
          unit_price: unitPrice,
          discount: discountPercentage || discountAmount,
          discount_amount: discountAmount,
          discounted_unit_price: discountedUnitPrice,
          discount_in_percentage: discountPercentage > 0 ? 1 : 0,
          total: Number(item.totalAmount ?? 0),
        };
      }),
    };
    const companyInfo = {
      name: business.name,
      legalName: business.legalName,
      address: business.address,
      mobile: business.phone,
      phone: business.phone,
      supportPhone: business.customerSupportNumber,
      currency: business.currency,
      logo: logoDataUri,
    };
    const html = await this.documentTemplateRendererService.render(
      tenantDb,
      scopedBusinessId,
      DocumentTemplateDocumentType.SALE_INVOICE,
      {
        invoice: templateInvoice,
        companyInfo,
        invoiceNo: mappedInvoice.invoiceNumber,
        showBalanceDetails,
      },
      tenantId,
      clientIp,
      actorUserId,
      buildPublicDocumentViewUrl('sale-invoice', invoice.id, tenantName),
    );
    const buffer = await this.pdfRendererService.renderHtmlToPdf({
      html,
      enforceSinglePage: false,
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'SALE_INVOICE_PDF_DOWNLOADED',
      description: `Sale invoice ${invoice.invoiceNumber} PDF downloaded`,
      metadata: { saleInvoiceId: invoice.id },
    });

    return {
      buffer,
      filename: `${safePdfFilenamePart(invoice.invoiceNumber)}.pdf`,
    };
  }

  async softDeleteBySaleOrder(
    manager: EntityManager,
    saleOrderId: string,
  ): Promise<string[]> {
    const invoices = await manager.getRepository(SaleInvoice).find({
      where: { saleOrderId, deletedAt: IsNull() },
      select: ['id'],
    });

    if (!invoices.length) {
      return [];
    }

    const invoiceIds = invoices.map((invoice) => invoice.id);
    await manager.getRepository(SaleInvoice).softDelete(invoiceIds);
    return invoiceIds;
  }
}
