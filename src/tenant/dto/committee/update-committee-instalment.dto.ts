import {
  IsDateString,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class UpdateCommitteeInstalmentDto {
  @IsOptional()
  @IsDateString()
  instalmentMonth?: string;

  @IsOptional()
  @IsDateString()
  dueDate?: string | null;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  instalmentAmount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  remarks?: string | null;
}
