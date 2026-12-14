import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export class CreateClaimItemDto {
  /** When claim is by invoice — links this line to a sale invoice item. */
  @IsOptional()
  @IsUUID()
  saleInvoiceItemId?: string;

  /** Required for manual claims; optional when saleInvoiceItemId is set (filled from invoice). */
  @ValidateIf((dto: CreateClaimItemDto) => !dto.saleInvoiceItemId)
  @IsUUID()
  productId?: string;

  @IsOptional()
  @IsUUID()
  productFlavourId?: string | null;

  @ValidateIf((dto: CreateClaimItemDto) => !dto.saleInvoiceItemId)
  @IsUUID()
  uomId?: string;

  /**
   * Required for manual claims.
   * For invoice lines: optional if invoice item already has warehouseId.
   */
  @ValidateIf((dto: CreateClaimItemDto) => !dto.saleInvoiceItemId)
  @IsUUID()
  warehouseId?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  claimedQuantity: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  /** Proof image URL / S3 key (optional). */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  proofImage?: string | null;
}
