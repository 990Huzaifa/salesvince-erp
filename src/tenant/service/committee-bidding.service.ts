import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ActivityLogService } from './activity-log.service';
import { CommitteeService } from './committee.service';
import { CreateCommitteeBiddingDto } from '../dto/committee/create-committee-bidding.dto';
import { UpdateCommitteeBiddingDto } from '../dto/committee/update-committee-bidding.dto';
import {
  Committee,
  CommitteeStatus,
} from 'src/tenant-db/entities/committee.entity';
import { CommitteeBidding } from 'src/tenant-db/entities/committee-bidding.entity';

@Injectable()
export class CommitteeBiddingService {
  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly committeeService: CommitteeService,
  ) {}

  private assertBusinessId(businessId?: string): string {
    if (!businessId) {
      throw new BadRequestException('Business context is required');
    }
    return businessId;
  }

  private parseDate(value: string, field: string): Date {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(`Invalid ${field}`);
    }
    return date;
  }

  private roundAmount(value: number): number {
    return Math.round(value * 100) / 100;
  }

  private computeNetAmount(faceValue: number, deduction: number): number {
    const net = this.roundAmount(faceValue - deduction);
    if (net < 0) {
      throw new BadRequestException(
        'winningBidDeduction cannot exceed committeeFaceValue',
      );
    }
    return net;
  }

  private mapBidding(bidding: CommitteeBidding) {
    return {
      id: bidding.id,
      committeeId: bidding.committeeId,
      biddingMonth: bidding.biddingMonth,
      biddingDate: bidding.biddingDate,
      winningParticipant: bidding.winningParticipant,
      committeeFaceValue: Number(bidding.committeeFaceValue),
      winningBidDeduction: Number(bidding.winningBidDeduction),
      netAmountReceived: Number(bidding.netAmountReceived),
      remarks: bidding.remarks,
      createdAt: bidding.createdAt,
      updatedAt: bidding.updatedAt,
    };
  }

  private assertCommitteeAllowsRecords(committee: Committee): void {
    if (
      committee.status === CommitteeStatus.COMPLETED ||
      committee.status === CommitteeStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Cannot modify bidding on a completed or cancelled committee',
      );
    }
  }

  private async findBiddingForBusiness(
    tenantDb: DataSource,
    businessId: string,
    biddingId: string,
  ): Promise<CommitteeBidding> {
    const bidding = await tenantDb
      .getRepository(CommitteeBidding)
      .createQueryBuilder('bidding')
      .innerJoinAndSelect('bidding.committee', 'committee')
      .where('bidding.id = :biddingId', { biddingId })
      .andWhere('bidding.deletedAt IS NULL')
      .andWhere('committee.businessId = :businessId', { businessId })
      .andWhere('committee.deletedAt IS NULL')
      .getOne();

    if (!bidding) {
      throw new NotFoundException('Committee bidding not found');
    }

    return bidding;
  }

  private async assertUniqueBiddingMonth(
    tenantDb: DataSource,
    committeeId: string,
    biddingMonth: Date,
    excludeId?: string,
  ): Promise<void> {
    const qb = tenantDb
      .getRepository(CommitteeBidding)
      .createQueryBuilder('bidding')
      .where('bidding.committeeId = :committeeId', { committeeId })
      .andWhere('bidding.deletedAt IS NULL')
      .andWhere('bidding.biddingMonth = :biddingMonth', { biddingMonth });

    if (excludeId) {
      qb.andWhere('bidding.id != :excludeId', { excludeId });
    }

    const existing = await qb.getOne();
    if (existing) {
      throw new ConflictException(
        'A bidding record already exists for this committee and month',
      );
    }
  }

  async create(
    tenantDb: DataSource,
    businessId: string | undefined,
    dto: CreateCommitteeBiddingDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const committee = await this.committeeService.findCommitteeForBusiness(
      tenantDb,
      scopedBusinessId,
      dto.committeeId,
    );
    this.assertCommitteeAllowsRecords(committee);

    const biddingMonth = this.parseDate(dto.biddingMonth, 'biddingMonth');
    await this.assertUniqueBiddingMonth(tenantDb, committee.id, biddingMonth);

    const faceValue = this.roundAmount(
      Number(dto.committeeFaceValue ?? committee.committeeAmount),
    );
    const deduction = this.roundAmount(Number(dto.winningBidDeduction ?? 0));
    const netAmountReceived = this.computeNetAmount(faceValue, deduction);

    const created = await tenantDb.getRepository(CommitteeBidding).save(
      tenantDb.getRepository(CommitteeBidding).create({
        committeeId: committee.id,
        biddingMonth,
        biddingDate: this.parseDate(dto.biddingDate, 'biddingDate'),
        winningParticipant: dto.winningParticipant.trim(),
        committeeFaceValue: faceValue,
        winningBidDeduction: deduction,
        netAmountReceived,
        remarks: dto.remarks?.trim() || null,
      }),
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_BIDDING_CREATED',
      description: `Committee ${committee.committeeNumber} bidding recorded`,
      metadata: {
        committeeId: committee.id,
        biddingId: created.id,
        netAmountReceived: created.netAmountReceived,
      },
    });

    return { data: this.mapBidding(created) };
  }

  async list(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: {
      committeeId: string;
      page: number;
      limit: number;
    },
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const committee = await this.committeeService.findCommitteeForBusiness(
      tenantDb,
      scopedBusinessId,
      options.committeeId,
    );

    const page = Math.max(1, options.page || 1);
    const limit = Math.max(1, options.limit || 20);
    const skip = (page - 1) * limit;

    const [biddings, total] = await tenantDb
      .getRepository(CommitteeBidding)
      .createQueryBuilder('bidding')
      .where('bidding.committeeId = :committeeId', {
        committeeId: committee.id,
      })
      .andWhere('bidding.deletedAt IS NULL')
      .orderBy('bidding.biddingDate', 'DESC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_BIDDING_LISTED',
      description: `Committee ${committee.committeeNumber} biddings listed`,
      metadata: { committeeId: committee.id, total, page, limit },
    });

    return {
      data: biddings.map((row) => this.mapBidding(row)),
      meta: { total, page, limit },
    };
  }

  async view(
    tenantDb: DataSource,
    businessId: string | undefined,
    biddingId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const bidding = await this.findBiddingForBusiness(
      tenantDb,
      scopedBusinessId,
      biddingId,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_BIDDING_VIEWED',
      description: `Committee bidding ${bidding.id} viewed`,
      metadata: { committeeId: bidding.committeeId, biddingId: bidding.id },
    });

    return { data: this.mapBidding(bidding) };
  }

  async edit(
    tenantDb: DataSource,
    businessId: string | undefined,
    biddingId: string,
    dto: UpdateCommitteeBiddingDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const bidding = await this.findBiddingForBusiness(
      tenantDb,
      scopedBusinessId,
      biddingId,
    );
    this.assertCommitteeAllowsRecords(bidding.committee);

    if (dto.biddingMonth !== undefined) {
      const biddingMonth = this.parseDate(dto.biddingMonth, 'biddingMonth');
      await this.assertUniqueBiddingMonth(
        tenantDb,
        bidding.committeeId,
        biddingMonth,
        bidding.id,
      );
      bidding.biddingMonth = biddingMonth;
    }

    if (dto.biddingDate !== undefined) {
      bidding.biddingDate = this.parseDate(dto.biddingDate, 'biddingDate');
    }

    if (dto.winningParticipant !== undefined) {
      bidding.winningParticipant = dto.winningParticipant.trim();
    }

    const faceValue =
      dto.committeeFaceValue !== undefined
        ? this.roundAmount(Number(dto.committeeFaceValue))
        : Number(bidding.committeeFaceValue);
    const deduction =
      dto.winningBidDeduction !== undefined
        ? this.roundAmount(Number(dto.winningBidDeduction))
        : Number(bidding.winningBidDeduction);

    bidding.committeeFaceValue = faceValue;
    bidding.winningBidDeduction = deduction;
    bidding.netAmountReceived = this.computeNetAmount(faceValue, deduction);

    if (dto.remarks !== undefined) {
      bidding.remarks = dto.remarks?.trim() || null;
    }

    const updated = await tenantDb.getRepository(CommitteeBidding).save(bidding);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_BIDDING_UPDATED',
      description: `Committee bidding ${updated.id} updated`,
      metadata: {
        committeeId: updated.committeeId,
        biddingId: updated.id,
        netAmountReceived: updated.netAmountReceived,
      },
    });

    return { data: this.mapBidding(updated) };
  }

  async remove(
    tenantDb: DataSource,
    businessId: string | undefined,
    biddingId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const bidding = await this.findBiddingForBusiness(
      tenantDb,
      scopedBusinessId,
      biddingId,
    );
    this.assertCommitteeAllowsRecords(bidding.committee);

    await tenantDb.getRepository(CommitteeBidding).softRemove(bidding);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_BIDDING_DELETED',
      description: `Committee bidding ${bidding.id} deleted`,
      metadata: { committeeId: bidding.committeeId, biddingId: bidding.id },
    });

    return { data: { id: bidding.id, deleted: true } };
  }
}
