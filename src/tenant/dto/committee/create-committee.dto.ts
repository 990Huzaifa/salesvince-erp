import {
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import { CommitteeFrequency } from 'src/tenant-db/entities/committee.entity';

export class CreateCommitteeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  committeeName: string;

  @IsNumber()
  @Min(0.01)
  committeeAmount: number;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  organizerName?: string;

  @IsInt()
  @Min(1)
  totalMembers: number;

  @IsOptional()
  @IsEnum(CommitteeFrequency)
  frequency?: CommitteeFrequency;

  @IsDateString()
  startDate: string;

  @IsOptional()
  @IsDateString()
  expectedEndDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsUUID()
  @IsNotEmpty()
  committeeAccId: string;
}
