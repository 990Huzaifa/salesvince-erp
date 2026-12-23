import { MigrationInterface, QueryRunner } from 'typeorm';

export class WarrantyEnabled1792500000000 implements MigrationInterface {
  name = 'WarrantyEnabled1792500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "business_settings"
      ADD "warrantyEnabled" boolean NOT NULL DEFAULT false
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "business_settings"
      DROP COLUMN "warrantyEnabled"
    `);
  }
}
