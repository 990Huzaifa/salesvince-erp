import { MigrationInterface, QueryRunner } from 'typeorm';

const SALE_ITEM_TABLES = [
  'sale_order_items',
  'delivery_note_items',
  'sale_invoice_items',
] as const;

export class SaleItemWarranty1792490000000 implements MigrationInterface {
  name = 'SaleItemWarranty1792490000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of SALE_ITEM_TABLES) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD "warranty" character varying`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of SALE_ITEM_TABLES) {
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN "warranty"`,
      );
    }
  }
}
