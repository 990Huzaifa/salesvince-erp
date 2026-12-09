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
@Index(['committeeId', 'instalmentNumber'], { unique: true })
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

  /** Monthly sequence (1..N). */
  @Column({ type: 'int' })
  instalmentNumber: number;

  /** Calendar month this instalment belongs to (e.g. first day of month). */
  @Column({ type: 'date' })
  instalmentMonth: Date;

  @Column({ type: 'date', nullable: true })
  dueDate: Date | null;

  /** Actual payable amount for this month (variable). */
  @Column({ type: 'decimal', precision: 20, scale: 2 })
  instalmentAmount: number;

  @Column({ type: 'text', nullable: true })
  remarks: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @DeleteDateColumn({ nullable: true })
  deletedAt: Date | null;
}
