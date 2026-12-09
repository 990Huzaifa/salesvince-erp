import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Committee } from './committee.entity';

@Entity('committee_biddings')
@Index(['committeeId', 'biddingMonth'], { unique: true })
export class CommitteeBidding {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  committeeId: string;

  @ManyToOne(() => Committee, (committee) => committee.biddings, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'committeeId' })
  committee: Committee;

  @Column({ type: 'date' })
  biddingMonth: Date;

  @Column({ type: 'date' })
  biddingDate: Date;

  @Column()
  winningParticipant: string;

  /** Original committee face value at bidding time. */
  @Column({ type: 'decimal', precision: 20, scale: 2 })
  committeeFaceValue: number;

  /** Discount agreed through bidding. */
  @Column({ type: 'decimal', precision: 20, scale: 2, default: 0 })
  winningBidDeduction: number;

  /** Net = face value - winning bid deduction. */
  @Column({ type: 'decimal', precision: 20, scale: 2 })
  netAmountReceived: number;

  @Column({ type: 'text', nullable: true })
  remarks: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn({ nullable: true })
  deletedAt: Date | null;
}
