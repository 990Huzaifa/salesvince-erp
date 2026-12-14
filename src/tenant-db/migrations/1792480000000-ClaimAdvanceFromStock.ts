import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Customer claim can be fulfilled from sellable warehouse stock
 * while the defective unit is still at the vendor. Vendor return
 * later restocks that warehouse instead of a second customer delivery.
 */
export class ClaimAdvanceFromStock1792480000000 implements MigrationInterface {
  name = 'ClaimAdvanceFromStock1792480000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE "public"."claims_advanceflag_enum" AS ENUM(
        'NONE',
        'ISSUED_FROM_STOCK',
        'RESTOCKED',
        'VENDOR_SHORT'
      )
    `);
    await queryRunner.query(`
      ALTER TABLE "claims"
      ADD "advanceFlag" "public"."claims_advanceflag_enum" NOT NULL DEFAULT 'NONE'
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_claims_advanceFlag" ON "claims" ("advanceFlag")
    `);
    await queryRunner.query(`
      ALTER TABLE "claim_items"
      ADD "qtyIssuedFromStock" integer NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      ALTER TABLE "claim_items"
      ADD "qtyRestocked" integer NOT NULL DEFAULT 0
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "claim_items" DROP COLUMN "qtyRestocked"`,
    );
    await queryRunner.query(
      `ALTER TABLE "claim_items" DROP COLUMN "qtyIssuedFromStock"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_claims_advanceFlag"`);
    await queryRunner.query(`ALTER TABLE "claims" DROP COLUMN "advanceFlag"`);
    await queryRunner.query(`DROP TYPE "public"."claims_advanceflag_enum"`);
  }
}
