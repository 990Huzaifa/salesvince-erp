import { PartialType } from '@nestjs/mapped-types';
import {
  ArrayMinSize,
  IsArray,
  IsOptional,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CreateProductPricingUpdateDto } from './create-product-pricing-update.dto';
import { CreateProductPricingUpdateItemDto } from './create-product-pricing-update-item.dto';

export class UpdateProductPricingUpdateDto extends PartialType(
  CreateProductPricingUpdateDto,
) {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateProductPricingUpdateItemDto)
  items?: CreateProductPricingUpdateItemDto[];
}
