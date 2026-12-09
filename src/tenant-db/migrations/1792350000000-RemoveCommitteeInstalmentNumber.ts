import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Drop instalmentNumber from committee_instalments.
 * Schedule is ordered by instalmentMonth instead.
 */
export class RemoveCommitteeInstalmentNumber1792350000000
  implements MigrationInterface
{
  name = 'RemoveCommitteeInstalmentNumber1792350000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_committee_instalments_committee_number"`,
    );
    await queryRunner.query(
      `ALTER TABLE "committee_instalments" DROP COLUMN "instalmentNumber"`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX "IDX_committee_instalments_committee_month"
      ON "committee_instalments" ("committeeId", "instalmentMonth")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_committee_instalments_committee_month"`,
    );
    await queryRunner.query(
      `ALTER TABLE "committee_instalments" ADD "instalmentNumber" integer`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX "IDX_committee_instalments_committee_number"
      ON "committee_instalments" ("committeeId", "instalmentNumber")
    `);
  }
}
