import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CreateProductPricingUpdateItemDto } from './create-product-pricing-update-item.dto';

export class CreateProductPricingUpdateDto {
  @IsDateString()
  effectiveDate: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  remarks?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateProductPricingUpdateItemDto)
  items: CreateProductPricingUpdateItemDto[];
}
