import { Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, OneToMany, PrimaryGeneratedColumn, UpdateDateColumn } from "typeorm";
import { User } from "./user.entity";
import { Product, ProductFlavour, ProductPricing, Uom } from "./product.entity";
import { Business } from "./business.entity";
import { DeliveryNote } from "./delivery-note.entity";
import { Party } from "./party.entity";
import { SaleInvoice } from "./sale-invoice.entity";
import { Warehouse } from "./warehouse.entity";
import { Service } from "./service.entity";
import { SALE_ITEM_TYPE_ENUM_NAME, SaleItemType } from "./sale-item-type";


export enum OrderStatus {
    PREBOOKED = 'PREBOOKED',
    PENDING = 'PENDING',
    APPROVED = 'APPROVED',
    REJECTED = 'REJECTED',
    CANCELLED = 'CANCELLED',
}

@Entity({ name: 'sale_orders' })
export class SaleOrder {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    businessId: string;

    @ManyToOne(() => Business, (business) => business.saleOrders, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'businessId' })
    business: Business;

    @Column({ type: 'uuid'})
    customerId: string;

    @ManyToOne(() => Party, (party) => party.saleOrders, {onDelete: 'CASCADE' })
    @JoinColumn({ name: 'customerId' })
    customer: Party;

    @Column({ unique: true })
    orderNumber: string;

    @Column({ type: 'enum', enum: OrderStatus })
    orderStatus: OrderStatus;

    /** True when created via prebook API; stays true after approve/fulfill. */
    @Column({ type: 'boolean', default: false })
    isPrebooking: boolean;

    @Column({ type: 'decimal', precision: 18, scale: 2})
    orderTotal: number;

    @Column({type: 'decimal', precision: 18, scale: 2, default: 0})
    deliveryCost: number;

    @Column({ type: 'decimal', precision: 18, scale: 2, default: 0 })
    taxPercentage: number;

    @Column({ type: 'decimal', precision: 18, scale: 2, default: 0 })
    taxAmount: number;

    @Column({ type: 'decimal', precision: 18, scale: 2, default: 0 })
    discountPercentage: number;

    @Column({ type: 'decimal', precision: 18, scale: 2, default: 0 })
    discountAmount: number;

    @Column({ type: 'decimal', precision: 18, scale: 2, default: 0 })
    totalAmount: number;

    @Column({nullable: true})
    notes: string;
    
    @Column({ nullable: true, default: null })
    createdBy: string;

    @ManyToOne(() => User, { onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'createdBy' })
    createdByUser: User | null;   

    @Column()
    orderDate: Date;

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;

    @OneToMany(() => DeliveryNote, (deliveryNote) => deliveryNote.saleOrder, { onDelete: 'CASCADE' })
    deliveryNotes: DeliveryNote[];

    @OneToMany(() => SaleInvoice, (saleInvoice) => saleInvoice.saleOrder, { onDelete: 'CASCADE' })
    saleInvoices: SaleInvoice[];

    @OneToMany(() => SaleOrderItem, (item) => item.saleOrder)
    items: SaleOrderItem[];
}

@Entity({ name: 'sale_order_items' })
export class SaleOrderItem {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    saleOrderId: string;

    @ManyToOne(() => SaleOrder, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'saleOrderId' })
    saleOrder: SaleOrder;

    @Column({
        type: 'enum',
        enum: SaleItemType,
        enumName: SALE_ITEM_TYPE_ENUM_NAME,
        default: SaleItemType.PRODUCT,
    })
    itemType: SaleItemType;

    @Column({ type: 'uuid', nullable: true })
    serviceId: string | null;

    @ManyToOne(() => Service, { nullable: true, onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'serviceId' })
    service: Service | null;

    @Column({ type: 'uuid', nullable: true })
    productId: string | null;

    @ManyToOne(() => Product, (product) => product.saleOrderItems, { nullable: true, onDelete: 'CASCADE' })
    @JoinColumn({ name: 'productId' })
    product: Product | null;

    @Column({nullable: true})
    productFlavourId: string;

    @ManyToOne(() => ProductFlavour, { onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'productFlavourId' })
    productFlavour: ProductFlavour;

    @Column({ type: 'uuid', nullable: true })
    uomId: string | null;

    @ManyToOne(() => Uom, { nullable: true, onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'uomId' })
    uom: Uom | null;

    @Column({ type: 'uuid', nullable: true })
    warehouseId: string | null;

    @ManyToOne(() => Warehouse, { nullable: true, onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'warehouseId' })
    warehouse: Warehouse | null;

    @Column({type: 'decimal', precision: 18, scale: 2})
    purchaseUnitPrice: number;

    @Column({type: 'decimal', precision: 18, scale: 2})
    saleUnitPrice: number;

    @Column()
    quantity: number;

    @Column({type: 'decimal', precision: 18, scale: 2, default: 0})
    discountPercentage: number;

    @Column({type: 'decimal', precision: 18, scale: 2, default: 0})
    discountAmount: number;

    @Column({type: 'decimal', precision: 18, scale: 2, default: 0})
    totalAmount: number;

    @Column({ type: 'varchar', nullable: true, default: null })
    warranty: string | null;

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;
}