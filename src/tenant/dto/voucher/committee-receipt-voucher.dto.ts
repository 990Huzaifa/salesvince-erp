import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { VoucherPaymentFieldsDto } from './shared-voucher-fields.dto';

export class CreateCommitteeReceiptVoucherItemDto extends VoucherPaymentFieldsDto {
  @IsUUID()
  committeeId: string;

  @IsUUID()
  committeeBiddingId: string;

  @IsUUID()
  accId: string;
}

export class CreateCommitteeReceiptVouchersDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateCommitteeReceiptVoucherItemDto)
  vouchers: CreateCommitteeReceiptVoucherItemDto[];
}

export class UpdateCommitteeReceiptVoucherDto extends PartialType(
  CreateCommitteeReceiptVoucherItemDto,
) {}
