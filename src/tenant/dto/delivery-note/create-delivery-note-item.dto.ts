import { IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';

export class CreateDeliveryNoteItemDto {
  @IsUUID()
  saleOrderItemId: string;

  @IsInt()
  @Min(0)
  deliveredQuantity: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  warranty?: string | null;
}

/** Warranty override on delivery-note create; quantities still come from the sale order. */
export class CreateDeliveryNoteItemWarrantyDto {
  @IsUUID()
  saleOrderItemId: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  warranty?: string | null;
}
