import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Underpaid instalment remainder is profit (not outstanding).
 * Renames column outstanding → profit when present; otherwise adds profit.
 */
export class RenameCommitteeInstalmentOutstandingToProfit1792360000000
  implements MigrationInterface
{
  name = 'RenameCommitteeInstalmentOutstandingToProfit1792360000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'committee_instalments'
            AND column_name = 'outstanding'
        ) THEN
          ALTER TABLE "committee_instalments"
          RENAME COLUMN "outstanding" TO "profit";
        ELSIF NOT EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'committee_instalments'
            AND column_name = 'profit'
        ) THEN
          ALTER TABLE "committee_instalments"
          ADD "profit" numeric(20,2) NOT NULL DEFAULT 0;
        END IF;
      END $$;
    `);

    // Existing rows: unpaid remainder = instalmentAmount − posted payments (profit, not outstanding).
    await queryRunner.query(`
      UPDATE "committee_instalments" AS i
      SET "profit" = GREATEST(
        0,
        ROUND(
          COALESCE(i."instalmentAmount", 0)
          - COALESCE((
              SELECT SUM(v."paymentAmount")
              FROM "committee_payment_vouchers" v
              WHERE v."committeeInstalmentId" = i."id"
                AND v."status" = 'PAID'
            ), 0),
          2
        )
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'committee_instalments'
            AND column_name = 'profit'
        ) AND NOT EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'committee_instalments'
            AND column_name = 'outstanding'
        ) THEN
          ALTER TABLE "committee_instalments"
          RENAME COLUMN "profit" TO "outstanding";
        END IF;
      END $$;
    `);
  }
}
