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
import { ChartOfAccount } from './chart-of-account.entity';
import { CommitteeInstalment } from './committee-instalment.entity';
import { CommitteeBidding } from './committee-bidding.entity';

export enum CommitteeStatus {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
  PAYOUT_RECEIVED = 'PAYOUT_RECEIVED',
  SETTLEMENT_PENDING = 'SETTLEMENT_PENDING',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
}

export enum CommitteeFrequency {
  MONTHLY = 'MONTHLY',
}

@Entity('committees')
export class Committee {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  businessId: string;

  @ManyToOne(() => Business, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'businessId' })
  business: Business;

  @Column({ unique: true })
  committeeNumber: string;

  @Column()
  committeeName: string;

  /** Total face value of the committee. */
  @Column({ type: 'decimal', precision: 20, scale: 2 })
  committeeAmount: number;

  @Column({ nullable: true })
  organizerName: string | null;

  /** Planned number of members / instalments. */
  @Column({ type: 'int' })
  totalMembers: number;

  @Column({
    type: 'enum',
    enum: CommitteeFrequency,
    default: CommitteeFrequency.MONTHLY,
  })
  frequency: CommitteeFrequency;

  @Column({ type: 'date' })
  startDate: Date;

  @Column({ type: 'date', nullable: true })
  expectedEndDate: Date | null;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  /** Per-committee control / sub-ledger account. */
  @Column()
  committeeAccId: string;

  @ManyToOne(() => ChartOfAccount, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'committeeAccId' })
  committeeAcc: ChartOfAccount;

  @Column({
    type: 'enum',
    enum: CommitteeStatus,
    default: CommitteeStatus.DRAFT,
  })
  status: CommitteeStatus;

  @OneToMany(() => CommitteeInstalment, (instalment) => instalment.committee)
  instalments: CommitteeInstalment[];

  @OneToMany(() => CommitteeBidding, (bidding) => bidding.committee)
  biddings: CommitteeBidding[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn({ nullable: true })
  deletedAt: Date | null;
}
