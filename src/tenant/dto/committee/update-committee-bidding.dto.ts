import {
  IsDateString,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class UpdateCommitteeBiddingDto {
  @IsOptional()
  @IsDateString()
  biddingMonth?: string;

  @IsOptional()
  @IsDateString()
  biddingDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  winningParticipant?: string;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  committeeFaceValue?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  winningBidDeduction?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  remarks?: string | null;
}
