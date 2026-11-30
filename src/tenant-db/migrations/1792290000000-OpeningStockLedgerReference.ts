import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Must run outside a transaction: Postgres forbids using a newly added enum
 * value in the same transaction that added it (and older PG versions forbid
 * ADD VALUE inside a transaction entirely).
 */
export class OpeningStockLedgerReference1792290000000
  implements MigrationInterface
{
  name = 'OpeningStockLedgerReference1792290000000';

  transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."transactions_referencetype_enum" ADD VALUE IF NOT EXISTS 'OPENING_STOCK'`,
    );
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Postgres cannot easily remove a value from an enum; no-op.
  }
}
