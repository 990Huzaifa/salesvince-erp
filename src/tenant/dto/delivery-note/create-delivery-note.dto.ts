import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsOptional,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { DeliveryNoteStatus } from 'src/tenant-db/entities/delivery-note.entity';
import { CreateDeliveryNoteItemWarrantyDto } from './create-delivery-note-item.dto';

const CREATE_DELIVERY_NOTE_STATUSES = [
  DeliveryNoteStatus.PENDING,
  DeliveryNoteStatus.APPROVED,
] as const;

export class CreateDeliveryNoteDto {
  @IsUUID()
  saleOrderId: string;

  @IsDateString()
  deliveryNoteDate: string;

  /** Set by create-and-approve endpoint; clients should not send this. */
  @IsOptional()
  @IsIn(CREATE_DELIVERY_NOTE_STATUSES)
  status?: DeliveryNoteStatus;

  /**
   * Optional per-line warranty. Quantities still come from remaining sale-order qty.
   * When a line is omitted, warranty is copied from the sale order item.
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateDeliveryNoteItemWarrantyDto)
  items?: CreateDeliveryNoteItemWarrantyDto[];
}
