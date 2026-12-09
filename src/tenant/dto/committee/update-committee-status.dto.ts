import { IsEnum } from 'class-validator';
import { CommitteeStatus } from 'src/tenant-db/entities/committee.entity';

export class UpdateCommitteeStatusDto {
  @IsEnum(CommitteeStatus)
  status: CommitteeStatus;
}
