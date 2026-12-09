import {
  IsDateString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateCommitteeBiddingDto {
  @IsUUID()
  @IsNotEmpty()
  committeeId: string;

  @IsDateString()
  biddingMonth: string;

  @IsDateString()
  biddingDate: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  winningParticipant: string;

  /** Defaults to committee face value when omitted. */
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
  remarks?: string;
}
