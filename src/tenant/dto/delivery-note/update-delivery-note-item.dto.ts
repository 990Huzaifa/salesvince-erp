import { IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';

export class UpdateDeliveryNoteItemDto {
  @IsOptional()
  @IsUUID()
  id?: string;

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
