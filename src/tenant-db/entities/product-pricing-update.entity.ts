import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Business } from './business.entity';
import { User } from './user.entity';
import {
  Product,
  ProductPricing,
  ProductPricingType,
  Uom,
} from './product.entity';

export enum ProductPricingUpdateStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

@Entity('product_pricing_updates')
export class ProductPricingUpdate {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  businessId: string;

  @ManyToOne(() => Business, (business) => business.productPricingUpdates, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'businessId' })
  business: Business;

  @Column({ unique: true })
  pricingUpdateNumber: string;

  @Column({ type: 'timestamp' })
  effectiveDate: Date;

  @Column({ type: 'text', nullable: true })
  remarks: string | null;

  @Column('uuid')
  createdBy: string;

  @ManyToOne(() => User, (user) => user.productPricingUpdates, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'createdBy' })
  createdByUser: User;

  @Column({
    type: 'enum',
    enum: ProductPricingUpdateStatus,
  })
  status: ProductPricingUpdateStatus;

  @Column({ type: 'uuid', nullable: true })
  jobId: string | null;

  @Column({ type: 'text', nullable: true })
  failureReason: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn({ nullable: true })
  deletedAt: Date | null;

  @OneToMany(() => ProductPricingUpdateItem, (item) => item.pricingUpdate, {
    onDelete: 'CASCADE',
  })
  items: ProductPricingUpdateItem[];
}

@Entity('product_pricing_update_items')
export class ProductPricingUpdateItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  pricingUpdateId: string;

  @ManyToOne(() => ProductPricingUpdate, (update) => update.items, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'pricingUpdateId' })
  pricingUpdate: ProductPricingUpdate;

  @Column()
  productId: string;

  @ManyToOne(() => Product, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'productId' })
  product: Product;

  @Column()
  productPricingId: string;

  @ManyToOne(() => ProductPricing, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'productPricingId' })
  productPricing: ProductPricing;

  @Column()
  uomId: string;

  @ManyToOne(() => Uom, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'uomId' })
  uom: Uom;

  @Column({
    type: 'enum',
    enum: ProductPricingType,
  })
  pricingType: ProductPricingType;

  @Column({ type: 'decimal', precision: 18, scale: 2 })
  purchaseUnitPrice: number;

  @Column({ type: 'decimal', precision: 18, scale: 2 })
  saleUnitMarginAmount: number;

  @Column({ type: 'decimal', precision: 18, scale: 2 })
  saleUnitMarginPercentage: number;

  @Column({ type: 'decimal', precision: 18, scale: 2, default: 0 })
  purchasePercentage: number;

  @Column({ type: 'decimal', precision: 18, scale: 2, default: 0 })
  salePercentage: number;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
