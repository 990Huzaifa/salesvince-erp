import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  RelationId,
  UpdateDateColumn,
} from 'typeorm';
import { Business } from '../business.entity';
import { Party } from '../party.entity';
import { Product, ProductFlavour, Uom } from '../product.entity';
import { SaleInvoice, SaleInvoiceItem } from '../sale-invoice.entity';
import { User } from '../user.entity';
import { Warehouse } from '../warehouse.entity';
import { ClaimAdditionalCost } from './claim-additional-costs.entity';
import { ClaimDiscard, ClaimDiscardItem } from './claim-discards.entity';
import { ClaimFulfillment, ClaimFulfillmentItem } from './claim-fulfillments.entity';
import { ClaimVendorReceipt, ClaimVendorReceiptItem } from './claim-vendor-receipts.entity';
import { ClaimVendorShipment, ClaimVendorShipmentItem } from './claim-vendor-shipments.entity';

export enum ClaimSourceType {
  CUSTOMER = 'CUSTOMER',
  OWN_LOCATION = 'OWN_LOCATION',
}

export enum ClaimStatus {
  DRAFT = 'DRAFT',
  SUBMITTED = 'SUBMITTED',
  VALIDATED = 'VALIDATED',
  INVALID_DISCARDED = 'INVALID_DISCARDED',
  SENT_TO_VENDOR = 'SENT_TO_VENDOR',
  RECEIVED_FROM_VENDOR = 'RECEIVED_FROM_VENDOR',
  VENDOR_ACCEPTED = 'VENDOR_ACCEPTED',
  VENDOR_REJECTED_DISCARD = 'VENDOR_REJECTED_DISCARD',
  DELIVERED_TO_CUSTOMER = 'DELIVERED_TO_CUSTOMER',
  RETURNED_TO_LOCATION = 'RETURNED_TO_LOCATION',
  CLOSED = 'CLOSED',
}

/**
 * Warehouse-stock advance path for CUSTOMER claims.
 * NONE = wait for vendor, then deliver.
 * ISSUED_FROM_STOCK = customer already received sellable stock; vendor return still open.
 * RESTOCKED = vendor goods posted back into warehouse inventory; claim closed.
 * VENDOR_SHORT = customer was issued from stock, but vendor did not return the full qty.
 */
export enum ClaimAdvanceFlag {
  NONE = 'NONE',
  ISSUED_FROM_STOCK = 'ISSUED_FROM_STOCK',
  RESTOCKED = 'RESTOCKED',
  VENDOR_SHORT = 'VENDOR_SHORT',
}

export enum ClaimItemUnitOutcome {
  PENDING = 'PENDING',
  VENDOR_ACCEPTED = 'VENDOR_ACCEPTED',
  VENDOR_REJECTED = 'VENDOR_REJECTED',
  DISCARDED = 'DISCARDED',
  DELIVERED = 'DELIVERED',
  RETURNED_TO_STOCK = 'RETURNED_TO_STOCK',
}

export enum ClaimDiscardType {
  AS_IS = 'AS_IS',
  SCRAP = 'SCRAP',
}

/** Vendor return / customer settlement type. */
export enum ClaimSettlementType {
  REPLACEMENT = 'REPLACEMENT',
  REPAIRED = 'REPAIRED',
  CREDIT = 'CREDIT',
}

/**
 * FK rule for this file: one owner only.
 * - Relation uses @ManyToOne + @JoinColumn (DB column + FK)
 * - Id exposed via @RelationId (read helper — NOT a second @Column)
 * Never pair @Column('xId') with @JoinColumn({ name: 'xId' }).
 */

@Entity('claims')
export class Claim {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Business, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'businessId' })
  business: Business;

  @RelationId((claim: Claim) => claim.business)
  businessId: string;

  @Column({ unique: true })
  claimNumber: string;

  @Column({ type: 'date' })
  claimDate: Date;

  @Column({
    type: 'enum',
    enum: ClaimSourceType,
  })
  sourceType: ClaimSourceType;

  /** Customer when sourceType = CUSTOMER */
  @ManyToOne(() => Party, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'partyId' })
  party: Party | null;

  @RelationId((claim: Claim) => claim.party)
  partyId: string | null;

  /** Own warehouse/showroom when sourceType = OWN_LOCATION */
  @ManyToOne(() => Warehouse, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'warehouseId' })
  warehouse: Warehouse | null;

  @RelationId((claim: Claim) => claim.warehouse)
  warehouseId: string | null;

  /** Set when claim is sent to vendor */
  @ManyToOne(() => Party, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'vendorId' })
  vendor: Party | null;

  @RelationId((claim: Claim) => claim.vendor)
  vendorId: string | null;

  /**
   * Optional sale invoice for CUSTOMER claims.
   * Null = manual claim (no invoice); set = claim linked to that invoice.
   */
  @ManyToOne(() => SaleInvoice, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'saleInvoiceId' })
  saleInvoice: SaleInvoice | null;

  @RelationId((claim: Claim) => claim.saleInvoice)
  saleInvoiceId: string | null;

  @Column({
    type: 'enum',
    enum: ClaimStatus,
    default: ClaimStatus.DRAFT,
  })
  status: ClaimStatus;

  @Column({
    type: 'enum',
    enum: ClaimAdvanceFlag,
    enumName: 'claims_advanceflag_enum',
    default: ClaimAdvanceFlag.NONE,
  })
  advanceFlag: ClaimAdvanceFlag;

  @Column({ type: 'boolean', nullable: true })
  isValid: boolean | null;

  @Column({ type: 'text', nullable: true })
  invalidReason: string | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'createdBy' })
  createdByUser: User | null;

  @RelationId((claim: Claim) => claim.createdByUser)
  createdBy: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  closedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @OneToMany(() => ClaimItem, (item) => item.claim)
  items: ClaimItem[];

  @OneToMany(() => ClaimBatch, (batch) => batch.claim)
  batches: ClaimBatch[];

  @OneToMany(() => ClaimVendorShipment, (shipment) => shipment.claim)
  vendorShipments: ClaimVendorShipment[];

  @OneToMany(() => ClaimVendorReceipt, (receipt) => receipt.claim)
  vendorReceipts: ClaimVendorReceipt[];

  @OneToMany(() => ClaimDiscard, (discard) => discard.claim)
  discards: ClaimDiscard[];

  @OneToMany(() => ClaimFulfillment, (fulfillment) => fulfillment.claim)
  fulfillments: ClaimFulfillment[];

  @OneToMany(() => ClaimAdditionalCost, (cost) => cost.claim)
  additionalCosts: ClaimAdditionalCost[];
}

@Entity('claim_items')
export class ClaimItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Claim, (claim) => claim.items, {
    onDelete: 'CASCADE',
    nullable: false,
  })
  @JoinColumn({ name: 'claimId' })
  claim: Claim;

  @RelationId((item: ClaimItem) => item.claim)
  claimId: string;

  @ManyToOne(() => Product, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'productId' })
  product: Product;

  @RelationId((item: ClaimItem) => item.product)
  productId: string;

  @ManyToOne(() => ProductFlavour, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'productFlavourId' })
  productFlavour: ProductFlavour | null;

  @RelationId((item: ClaimItem) => item.productFlavour)
  productFlavourId: string | null;

  @ManyToOne(() => Uom, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'uomId' })
  uom: Uom;

  @RelationId((item: ClaimItem) => item.uom)
  uomId: string;

  @ManyToOne(() => Warehouse, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'warehouseId' })
  warehouse: Warehouse;

  @RelationId((item: ClaimItem) => item.warehouse)
  warehouseId: string;

  /** Optional link to sale invoice line when claim is by invoice. */
  @ManyToOne(() => SaleInvoiceItem, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'saleInvoiceItemId' })
  saleInvoiceItem: SaleInvoiceItem | null;

  @RelationId((item: ClaimItem) => item.saleInvoiceItem)
  saleInvoiceItemId: string | null;

  @Column({ type: 'int' })
  claimedQuantity: number;

  /** Running totals — balances derived in services, never typed by UI. */
  @Column({ type: 'int', default: 0 })
  qtyDiscarded: number;

  @Column({ type: 'int', default: 0 })
  qtySent: number;

  @Column({ type: 'int', default: 0 })
  qtyReceived: number;

  @Column({ type: 'int', default: 0 })
  qtyRejected: number;

  /** Delivered to customer or returned to location. */
  @Column({ type: 'int', default: 0 })
  qtyGiven: number;

  /** Given to the customer from ERP warehouse stock before the vendor return. */
  @Column({ type: 'int', default: 0 })
  qtyIssuedFromStock: number;

  /** Vendor-accepted qty posted back into ERP warehouse stock. */
  @Column({ type: 'int', default: 0 })
  qtyRestocked: number;

  @Column({
    type: 'enum',
    enum: ClaimItemUnitOutcome,
    default: ClaimItemUnitOutcome.PENDING,
  })
  unitOutcome: ClaimItemUnitOutcome;

  @Column({
    type: 'enum',
    enum: ClaimDiscardType,
    nullable: true,
  })
  discardType: ClaimDiscardType | null;

  @Column({ type: 'text', nullable: true })
  discardReason: string | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ type: 'text', nullable: true })
  proofImage: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @OneToMany(() => ClaimBatch, (batch) => batch.claimItem)
  batches: ClaimBatch[];

  @OneToMany(() => ClaimVendorShipmentItem, (shipmentItem) => shipmentItem.claimItem)
  shipmentItems: ClaimVendorShipmentItem[];

  @OneToMany(() => ClaimVendorReceiptItem, (receiptItem) => receiptItem.claimItem)
  receiptItems: ClaimVendorReceiptItem[];

  @OneToMany(() => ClaimDiscardItem, (discardItem) => discardItem.claimItem)
  discardItems: ClaimDiscardItem[];

  @OneToMany(() => ClaimFulfillmentItem, (fulfillmentItem) => fulfillmentItem.claimItem)
  fulfillmentItems: ClaimFulfillmentItem[];
}

/**
 * Claim-module inventory only — not linked to ERP batchs / stock_balances.
 * Batch + stock-in happen on submit; later statuses reduce ClaimBatch + ClaimStock.
 */
@Entity('claim_batches')
export class ClaimBatch {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Business, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'businessId' })
  business: Business;

  @RelationId((batch: ClaimBatch) => batch.business)
  businessId: string;

  @ManyToOne(() => Claim, (claim) => claim.batches, {
    onDelete: 'CASCADE',
    nullable: false,
  })
  @JoinColumn({ name: 'claimId' })
  claim: Claim;

  @RelationId((batch: ClaimBatch) => batch.claim)
  claimId: string;

  @ManyToOne(() => ClaimItem, (item) => item.batches, {
    onDelete: 'CASCADE',
    nullable: false,
  })
  @JoinColumn({ name: 'claimItemId' })
  claimItem: ClaimItem;

  @RelationId((batch: ClaimBatch) => batch.claimItem)
  claimItemId: string;

  @Column()
  batchNumber: string;

  @ManyToOne(() => Product, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'productId' })
  product: Product;

  @RelationId((batch: ClaimBatch) => batch.product)
  productId: string;

  @ManyToOne(() => ProductFlavour, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'productFlavourId' })
  productFlavour: ProductFlavour | null;

  @RelationId((batch: ClaimBatch) => batch.productFlavour)
  productFlavourId: string | null;

  @ManyToOne(() => Uom, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'uomId' })
  uom: Uom;

  @RelationId((batch: ClaimBatch) => batch.uom)
  uomId: string;

  @ManyToOne(() => Warehouse, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'warehouseId' })
  warehouse: Warehouse;

  @RelationId((batch: ClaimBatch) => batch.warehouse)
  warehouseId: string;

  /** Remaining qty in this claim batch (drops on discard / deliver / return). */
  @Column({ type: 'int' })
  quantity: number;

  /** Original qty when batch was created from claim item. */
  @Column({ type: 'int' })
  originalQuantity: number;

  @Column({ type: 'date' })
  batchDate: Date;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn({ nullable: true })
  deletedAt: Date | null;

  @OneToMany(() => ClaimVendorShipmentItem, (shipmentItem) => shipmentItem.claimBatch)
  shipmentItems: ClaimVendorShipmentItem[];
}

/**
 * Aggregated claim-module stock (separate from ERP stock_balances).
 * Unique indexes live in DB migrations only — @Index cannot reference @RelationId fields.
 * (IDX_claim_stocks_active_with_flavour / IDX_claim_stocks_active_without_flavour)
 */
@Entity('claim_stocks')
export class ClaimStock {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Business, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'businessId' })
  business: Business;

  @RelationId((stock: ClaimStock) => stock.business)
  businessId: string;

  @ManyToOne(() => Warehouse, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'warehouseId' })
  warehouse: Warehouse;

  @RelationId((stock: ClaimStock) => stock.warehouse)
  warehouseId: string;

  @ManyToOne(() => Product, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'productId' })
  product: Product;

  @RelationId((stock: ClaimStock) => stock.product)
  productId: string;

  @ManyToOne(() => Uom, { onDelete: 'RESTRICT', nullable: false })
  @JoinColumn({ name: 'uomId' })
  uom: Uom;

  @RelationId((stock: ClaimStock) => stock.uom)
  uomId: string;

  @ManyToOne(() => ProductFlavour, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'productFlavourId' })
  productFlavour: ProductFlavour | null;

  @RelationId((stock: ClaimStock) => stock.productFlavour)
  productFlavourId: string | null;

  @Column({ type: 'int', default: 0 })
  quantityOnHand: number;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn({ nullable: true })
  deletedAt: Date | null;
}
