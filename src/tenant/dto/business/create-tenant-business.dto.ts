import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreateTenantBusinessDto {
  @IsString()
  @MinLength(1)
  name: string;

  @IsOptional()
  @IsString()
  legalName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  customerSupportNumber?: string | null;

  @IsOptional()
  @IsUUID('4')
  assetId?: string;
}
