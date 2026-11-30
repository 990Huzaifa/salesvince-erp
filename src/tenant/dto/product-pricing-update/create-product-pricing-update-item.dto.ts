import {
  IsEnum,
  IsNumber,
  IsUUID,
  Min,
  ValidateIf,
} from 'class-validator';
import { ProductPricingType } from 'src/tenant-db/entities/product.entity';

export class CreateProductPricingUpdateItemDto {
  @IsUUID()
  productId: string;

  @IsUUID()
  pricingId: string;

  @IsUUID()
  uomId: string;

  @IsEnum(ProductPricingType)
  pricingType: ProductPricingType;

  @IsNumber()
  @Min(0)
  purchaseUnitPrice: number;

  @ValidateIf(
    (item: CreateProductPricingUpdateItemDto) =>
      item.pricingType === ProductPricingType.BY_AMOUNT,
  )
  @IsNumber()
  @Min(0)
  saleUnitMarginAmount?: number;

  @ValidateIf(
    (item: CreateProductPricingUpdateItemDto) =>
      item.pricingType === ProductPricingType.BY_AMOUNT,
  )
  @IsNumber()
  @Min(0)
  saleUnitMarginPercentage?: number;

  @ValidateIf(
    (item: CreateProductPricingUpdateItemDto) =>
      item.pricingType === ProductPricingType.BY_MARGIN,
  )
  @IsNumber()
  @Min(0)
  purchasePercentage?: number;

  @ValidateIf(
    (item: CreateProductPricingUpdateItemDto) =>
      item.pricingType === ProductPricingType.BY_MARGIN,
  )
  @IsNumber()
  @Min(0)
  salePercentage?: number;
}
