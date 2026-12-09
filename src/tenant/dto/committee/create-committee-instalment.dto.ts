import {
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateCommitteeInstalmentDto {
  @IsUUID()
  @IsNotEmpty()
  committeeId: string;

  @IsInt()
  @Min(1)
  instalmentNumber: number;

  @IsDateString()
  instalmentMonth: string;

  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @IsNumber()
  @Min(0.01)
  instalmentAmount: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  remarks?: string;
}
