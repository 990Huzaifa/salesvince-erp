import { IsOptional, IsUUID } from 'class-validator';
import { ReportDateRangeQueryDto } from './report-date-range.query.dto';

export class ReportBrandWiseSalePurchaseQueryDto extends ReportDateRangeQueryDto {
  @IsOptional()
  @IsUUID()
  brandId?: string;
}
