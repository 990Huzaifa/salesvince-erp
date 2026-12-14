import { IsOptional, IsString, MaxLength } from 'class-validator';

export class IssueClaimFromStockDto {
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  notes?: string | null;
}
