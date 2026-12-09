import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';
import { Business } from './business.entity';
import { Party } from './party.entity';
import { Employee } from './hr/employee.entity';

export enum ChartOfAccountKind {
  SYSTEM = 'SYSTEM',
  BUSINESS = 'BUSINESS',
  PARTY_RECEIVABLE = 'PARTY_RECEIVABLE',
  PARTY_PAYABLE = 'PARTY_PAYABLE',
  EMPLOYEE_SALARY_PAYABLE = 'EMPLOYEE_SALARY_PAYABLE',
  PRODUCT_CATEGORY = 'PRODUCT_CATEGORY',
  PRODUCT_SUB_CATEGORY = 'PRODUCT_SUB_CATEGORY',
  PRODUCT_INVENTORY = 'PRODUCT_INVENTORY',
  SERVICE = 'SERVICE',
  COMMITTEE = 'COMMITTEE',
}

@Entity('chart_of_accounts')
@Index(['businessId', 'code'], { unique: true })
@Index(['businessId', 'partyId'])
@Index(['businessId', 'employeeId'])
@Index(['businessId', 'accountKind'])
export class ChartOfAccount {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  businessId: string;

  @ManyToOne(() => Business, (business) => business.chartOfAccounts, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'businessId' })
  business: Business;

  @Column({ type: 'uuid', nullable: true })
  partyId: string | null;

  @ManyToOne(() => Party, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'partyId' })
  party: Party | null;

  @Column({ type: 'uuid', nullable: true })
  employeeId: string | null;

  @ManyToOne(() => Employee, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'employeeId' })
  employee: Employee | null;

  @Column({ type: 'uuid', nullable: true })
  productCategoryId: string | null;

  @Column({ type: 'uuid', nullable: true })
  productSubCategoryId: string | null;

  @Column({ type: 'uuid', nullable: true })
  productId: string | null;

  @Column({ type: 'uuid', nullable: true })
  serviceId: string | null;

  @Column({
    type: 'enum',
    enum: ChartOfAccountKind,
    default: ChartOfAccountKind.SYSTEM,
  })
  accountKind: ChartOfAccountKind;

  @Column()
  name: string;

  @Column()
  code: string;

  @Column({ nullable: true })
  parentCode: string | null;

  @Column({ type: 'boolean', default: true })
  isPostable: boolean;

  @Column({ default: 0 })
  level1: number;

  @Column({ default: 0 })
  level2: number;

  @Column({ default: 0 })
  level3: number;

  @Column({ default: 0 })
  level4: number;

  @Column({ default: 0 })
  level5: number;

  @Column({ default: 0 })
  level6: number;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn({ nullable: true })
  deletedAt: Date | null;
}

export type AccountCodeLevels = Pick<
  ChartOfAccount,
  'level1' | 'level2' | 'level3' | 'level4' | 'level5' | 'level6'
>;
