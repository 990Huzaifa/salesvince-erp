import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString } from 'class-validator';

/** Must match body.confirm when dryRun=false. */
export const REPAIR_INVENTORY_LEDGER_CONFIRM = 'REPAIR_INVENTORY_LEDGER';

export class RepairInventoryLedgerDto {
  /**
   * Default true. When true, only scans and reports — no ledger writes.
   */
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null || value === '') {
      return true;
    }
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      return value.toLowerCase() !== 'false' && value !== '0';
    }
    return Boolean(value);
  })
  @IsBoolean()
  dryRun?: boolean = true;

  /**
   * Required when dryRun=false. Must equal REPAIR_INVENTORY_LEDGER.
   */
  @IsOptional()
  @IsString()
  confirm?: string;
}
