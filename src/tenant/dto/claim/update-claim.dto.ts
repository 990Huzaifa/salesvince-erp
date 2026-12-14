import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { CreateClaimItemDto } from './create-claim-item.dto';

export class UpdateClaimDto {
  @IsOptional()
  @IsDateString()
  claimDate?: string;

  @IsOptional()
  @IsUUID()
  partyId?: string | null;

  @IsOptional()
  @IsUUID()
  warehouseId?: string | null;

  /** Optional sale invoice (CUSTOMER claims). Pass null to clear. */
  @IsOptional()
  @IsUUID()
  saleInvoiceId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  notes?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateClaimItemDto)
  items?: CreateClaimItemDto[];
}
