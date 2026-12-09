import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import { ActivityLogService } from './activity-log.service';
import { CommitteeService } from './committee.service';
import { CreateCommitteeInstalmentDto } from '../dto/committee/create-committee-instalment.dto';
import { UpdateCommitteeInstalmentDto } from '../dto/committee/update-committee-instalment.dto';
import {
  Committee,
  CommitteeStatus,
} from 'src/tenant-db/entities/committee.entity';
import { CommitteeInstalment } from 'src/tenant-db/entities/committee-instalment.entity';
import {
  computeCommitteeInstalmentProfit,
  paymentStatusForInstalment,
  sumPostedCommitteeInstalmentPayments,
  sumPostedCommitteeInstalmentPaymentsByIds,
  syncCommitteeInstalmentProfit,
} from 'src/tenant-db/helpers/committee-instalment-profit.helper';

@Injectable()
export class CommitteeInstalmentService {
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

  private mapInstalment(
    instalment: CommitteeInstalment,
    paidAmount = 0,
  ) {
    const instalmentAmount = Number(instalment.instalmentAmount);
    const paid = this.roundAmount(paidAmount);
    const profit = computeCommitteeInstalmentProfit(instalmentAmount, paid);

    return {
      id: instalment.id,
      committeeId: instalment.committeeId,
      committee: instalment.committee
        ? {
            id: instalment.committee.id,
            committeeNumber: instalment.committee.committeeNumber,
            committeeName: instalment.committee.committeeName,
            status: instalment.committee.status,
          }
        : undefined,
      instalmentMonth: instalment.instalmentMonth,
      dueDate: instalment.dueDate,
      instalmentAmount,
      paidAmount: paid,
      /** Remainder after payments — profit, not outstanding. */
      profit,
      paymentStatus: paymentStatusForInstalment(instalmentAmount, paid),
      remarks: instalment.remarks,
      createdAt: instalment.createdAt,
      updatedAt: instalment.updatedAt,
    };
  }

  private assertCommitteeAllowsRecords(committee: Committee): void {
    if (
      committee.status === CommitteeStatus.COMPLETED ||
      committee.status === CommitteeStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Cannot modify instalments on a completed or cancelled committee',
      );
    }
  }

  private async findInstalmentForBusiness(
    tenantDb: DataSource,
    businessId: string,
    instalmentId: string,
  ): Promise<CommitteeInstalment> {
    const instalment = await tenantDb
      .getRepository(CommitteeInstalment)
      .createQueryBuilder('instalment')
      .innerJoinAndSelect('instalment.committee', 'committee')
      .where('instalment.id = :instalmentId', { instalmentId })
      .andWhere('instalment.deletedAt IS NULL')
      .andWhere('committee.businessId = :businessId', { businessId })
      .andWhere('committee.deletedAt IS NULL')
      .getOne();

    if (!instalment) {
      throw new NotFoundException('Committee instalment not found');
    }

    return instalment;
  }

  async create(
    tenantDb: DataSource,
    businessId: string | undefined,
    dto: CreateCommitteeInstalmentDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const committee = await this.committeeService.findCommitteeForBusiness(
      tenantDb,
      scopedBusinessId,
      dto.committeeId,
    );
    this.assertCommitteeAllowsRecords(committee);

    const existingCount = await tenantDb
      .getRepository(CommitteeInstalment)
      .count({
        where: {
          committeeId: committee.id,
          deletedAt: IsNull(),
        },
      });
    if (existingCount >= committee.totalMembers) {
      throw new BadRequestException(
        `Cannot add more than totalMembers (${committee.totalMembers}) instalments`,
      );
    }

    const instalmentMonth = this.parseDate(
      dto.instalmentMonth,
      'instalmentMonth',
    );

    const existingMonth = await tenantDb
      .getRepository(CommitteeInstalment)
      .findOne({
        where: {
          committeeId: committee.id,
          instalmentMonth,
          deletedAt: IsNull(),
        },
      });
    if (existingMonth) {
      throw new ConflictException(
        'An instalment already exists for this committee month',
      );
    }

    const instalmentAmount = this.roundAmount(Number(dto.instalmentAmount));
    const created = await tenantDb.getRepository(CommitteeInstalment).save(
      tenantDb.getRepository(CommitteeInstalment).create({
        committeeId: committee.id,
        instalmentMonth,
        dueDate: dto.dueDate
          ? this.parseDate(dto.dueDate, 'dueDate')
          : null,
        instalmentAmount,
        profit: instalmentAmount,
        remarks: dto.remarks?.trim() || null,
      }),
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_INSTALMENT_CREATED',
      description: `Committee ${committee.committeeNumber} instalment created`,
      metadata: {
        committeeId: committee.id,
        instalmentId: created.id,
        instalmentMonth: created.instalmentMonth,
      },
    });

    return { data: this.mapInstalment(created, 0) };
  }

  async list(
    tenantDb: DataSource,
    businessId: string | undefined,
    options: {
      committeeId?: string;
      page: number;
      limit: number;
    },
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);

    if (options.committeeId) {
      await this.committeeService.findCommitteeForBusiness(
        tenantDb,
        scopedBusinessId,
        options.committeeId,
      );
    }

    const page = Math.max(1, options.page || 1);
    const limit = Math.max(1, options.limit || 20);
    const skip = (page - 1) * limit;

    const qb = tenantDb
      .getRepository(CommitteeInstalment)
      .createQueryBuilder('instalment')
      .innerJoinAndSelect('instalment.committee', 'committee')
      .where('committee.businessId = :businessId', {
        businessId: scopedBusinessId,
      })
      .andWhere('committee.deletedAt IS NULL')
      .andWhere('instalment.deletedAt IS NULL');

    if (options.committeeId) {
      qb.andWhere('instalment.committeeId = :committeeId', {
        committeeId: options.committeeId,
      });
    }

    const [instalments, total] = await qb
      .orderBy('instalment.instalmentMonth', 'ASC')
      .addOrderBy('committee.committeeNumber', 'ASC')
      .skip(skip)
      .take(limit)
      .getManyAndCount();

    const paidById = await sumPostedCommitteeInstalmentPaymentsByIds(
      tenantDb,
      instalments.map((row) => row.id),
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_INSTALMENT_LISTED',
      description: options.committeeId
        ? `Committee instalments listed for committee ${options.committeeId}`
        : 'Committee instalments listed',
      metadata: {
        committeeId: options.committeeId ?? null,
        total,
        page,
        limit,
      },
    });

    return {
      data: instalments.map((row) =>
        this.mapInstalment(row, paidById.get(row.id) ?? 0),
      ),
      meta: { total, page, limit },
    };
  }

  async view(
    tenantDb: DataSource,
    businessId: string | undefined,
    instalmentId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const instalment = await this.findInstalmentForBusiness(
      tenantDb,
      scopedBusinessId,
      instalmentId,
    );

    const paidAmount = await sumPostedCommitteeInstalmentPayments(
      tenantDb,
      instalment.id,
    );
    await syncCommitteeInstalmentProfit(tenantDb, instalment.id);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_INSTALMENT_VIEWED',
      description: `Committee instalment ${instalment.id} viewed`,
      metadata: {
        committeeId: instalment.committeeId,
        instalmentId: instalment.id,
      },
    });

    return { data: this.mapInstalment(instalment, paidAmount) };
  }

  async edit(
    tenantDb: DataSource,
    businessId: string | undefined,
    instalmentId: string,
    dto: UpdateCommitteeInstalmentDto,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const instalment = await this.findInstalmentForBusiness(
      tenantDb,
      scopedBusinessId,
      instalmentId,
    );
    this.assertCommitteeAllowsRecords(instalment.committee);

    if (dto.instalmentMonth !== undefined) {
      const instalmentMonth = this.parseDate(
        dto.instalmentMonth,
        'instalmentMonth',
      );
      const existingMonth = await tenantDb
        .getRepository(CommitteeInstalment)
        .findOne({
          where: {
            committeeId: instalment.committeeId,
            instalmentMonth,
            deletedAt: IsNull(),
          },
        });
      if (existingMonth && existingMonth.id !== instalment.id) {
        throw new ConflictException(
          'An instalment already exists for this committee month',
        );
      }
      instalment.instalmentMonth = instalmentMonth;
    }

    if (dto.dueDate !== undefined) {
      instalment.dueDate = dto.dueDate
        ? this.parseDate(dto.dueDate, 'dueDate')
        : null;
    }

    if (dto.instalmentAmount !== undefined) {
      instalment.instalmentAmount = this.roundAmount(
        Number(dto.instalmentAmount),
      );
    }

    if (dto.remarks !== undefined) {
      instalment.remarks = dto.remarks?.trim() || null;
    }

    await tenantDb.getRepository(CommitteeInstalment).save(instalment);
    const synced = await syncCommitteeInstalmentProfit(tenantDb, instalment.id);
    const updated = await this.findInstalmentForBusiness(
      tenantDb,
      scopedBusinessId,
      instalment.id,
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_INSTALMENT_UPDATED',
      description: `Committee instalment ${updated.id} updated`,
      metadata: {
        committeeId: updated.committeeId,
        instalmentId: updated.id,
      },
    });

    return { data: this.mapInstalment(updated, synced.paidAmount) };
  }

  async remove(
    tenantDb: DataSource,
    businessId: string | undefined,
    instalmentId: string,
    actorUserId: string,
  ) {
    const scopedBusinessId = this.assertBusinessId(businessId);
    const instalment = await this.findInstalmentForBusiness(
      tenantDb,
      scopedBusinessId,
      instalmentId,
    );
    this.assertCommitteeAllowsRecords(instalment.committee);

    await tenantDb.getRepository(CommitteeInstalment).softRemove(instalment);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actorUserId,
      businessId: scopedBusinessId,
      action: 'COMMITTEE_INSTALMENT_DELETED',
      description: `Committee instalment ${instalment.id} deleted`,
      metadata: {
        committeeId: instalment.committeeId,
        instalmentId: instalment.id,
      },
    });

    return { data: { id: instalment.id, deleted: true } };
  }
}
