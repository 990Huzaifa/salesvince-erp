import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';
import { VoucherPaymentFieldsDto } from './shared-voucher-fields.dto';

export class CreateCommitteePaymentVoucherItemDto extends VoucherPaymentFieldsDto {
  @IsUUID()
  committeeId: string;

  @IsUUID()
  committeeInstalmentId: string;

  @IsUUID()
  accId: string;
}

export class CreateCommitteePaymentVouchersDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateCommitteePaymentVoucherItemDto)
  vouchers: CreateCommitteePaymentVoucherItemDto[];
}

export class UpdateCommitteePaymentVoucherDto extends PartialType(
  CreateCommitteePaymentVoucherItemDto,
) {}
