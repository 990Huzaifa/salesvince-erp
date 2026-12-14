import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Optional sale invoice link on CUSTOMER claims.
 * Without invoice = existing manual claim flow; with invoice = claim against invoice lines.
 */
export class ClaimOptionalSaleInvoice1792370000000
  implements MigrationInterface
{
  name = 'ClaimOptionalSaleInvoice1792370000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "claims"
      ADD "saleInvoiceId" uuid
    `);
    await queryRunner.query(`
      ALTER TABLE "claims"
      ADD CONSTRAINT "FK_claims_saleInvoice"
      FOREIGN KEY ("saleInvoiceId") REFERENCES "sale_invoices"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_claims_saleInvoiceId"
      ON "claims" ("saleInvoiceId")
    `);

    await queryRunner.query(`
      ALTER TABLE "claim_items"
      ADD "saleInvoiceItemId" uuid
    `);
    await queryRunner.query(`
      ALTER TABLE "claim_items"
      ADD CONSTRAINT "FK_claim_items_saleInvoiceItem"
      FOREIGN KEY ("saleInvoiceItemId") REFERENCES "sale_invoice_items"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_claim_items_saleInvoiceItemId"
      ON "claim_items" ("saleInvoiceItemId")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_claim_items_saleInvoiceItemId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "claim_items" DROP CONSTRAINT "FK_claim_items_saleInvoiceItem"`,
    );
    await queryRunner.query(
      `ALTER TABLE "claim_items" DROP COLUMN "saleInvoiceItemId"`,
    );

    await queryRunner.query(`DROP INDEX "public"."IDX_claims_saleInvoiceId"`);
    await queryRunner.query(
      `ALTER TABLE "claims" DROP CONSTRAINT "FK_claims_saleInvoice"`,
    );
    await queryRunner.query(`ALTER TABLE "claims" DROP COLUMN "saleInvoiceId"`);
  }
}
