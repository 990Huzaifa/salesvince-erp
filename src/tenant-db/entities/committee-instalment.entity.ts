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

@Entity('committee_instalments')
@Index(['committeeId', 'instalmentMonth'], { unique: true })
export class CommitteeInstalment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  committeeId: string;

  @ManyToOne(() => Committee, (committee) => committee.instalments, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'committeeId' })
  committee: Committee;

  /** Calendar month / due date for this instalment. */
  @Column({ type: 'date' })
  instalmentMonth: Date;

  @Column({ type: 'date', nullable: true })
  dueDate: Date | null;

  /** Actual payable amount for this month (variable). */
  @Column({ type: 'decimal', precision: 20, scale: 2 })
  instalmentAmount: number;

  /**
   * Unpaid remainder vs instalment amount after posted payments.
   * In committee flow this is profit (not outstanding receivable).
   * profit = max(0, instalmentAmount − Σ paid CPV)
   */
  @Column({ type: 'decimal', precision: 20, scale: 2, default: 0 })
  profit: number;

  @Column({ type: 'text', nullable: true })
  remarks: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn({ nullable: true })
  deletedAt: Date | null;
}
