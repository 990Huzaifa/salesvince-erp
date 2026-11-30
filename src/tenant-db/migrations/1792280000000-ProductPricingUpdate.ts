import { MigrationInterface, QueryRunner } from 'typeorm';

export class ProductPricingUpdate1792280000000 implements MigrationInterface {
  name = 'ProductPricingUpdate1792280000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."product_pricing_updates_status_enum" AS ENUM('PENDING', 'APPROVED', 'REJECTED')`,
    );

    await queryRunner.query(`
      CREATE TABLE "product_pricing_updates" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "businessId" uuid NOT NULL,
        "pricingUpdateNumber" character varying NOT NULL,
        "effectiveDate" TIMESTAMP NOT NULL,
        "remarks" text,
        "createdBy" uuid NOT NULL,
        "status" "public"."product_pricing_updates_status_enum" NOT NULL,
        "jobId" uuid,
        "failureReason" text,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "deletedAt" TIMESTAMP,
        CONSTRAINT "UQ_product_pricing_updates_number" UNIQUE ("pricingUpdateNumber"),
        CONSTRAINT "PK_product_pricing_updates" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "product_pricing_update_items" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "pricingUpdateId" uuid NOT NULL,
        "productId" uuid NOT NULL,
        "productPricingId" uuid NOT NULL,
        "uomId" uuid NOT NULL,
        "pricingType" "public"."product_pricings_pricingtype_enum" NOT NULL,
        "purchaseUnitPrice" numeric(18,2) NOT NULL,
        "saleUnitMarginAmount" numeric(18,2) NOT NULL,
        "saleUnitMarginPercentage" numeric(18,2) NOT NULL,
        "purchasePercentage" numeric(18,2) NOT NULL DEFAULT '0',
        "salePercentage" numeric(18,2) NOT NULL DEFAULT '0',
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_product_pricing_update_items" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      ALTER TABLE "product_pricing_updates"
      ADD CONSTRAINT "FK_product_pricing_updates_business"
      FOREIGN KEY ("businessId") REFERENCES "businesses"("id")
      ON DELETE CASCADE ON UPDATE NO ACTION
    `);

    await queryRunner.query(`
      ALTER TABLE "product_pricing_updates"
      ADD CONSTRAINT "FK_product_pricing_updates_created_by"
      FOREIGN KEY ("createdBy") REFERENCES "users"("id")
      ON DELETE CASCADE ON UPDATE NO ACTION
    `);

    await queryRunner.query(`
      ALTER TABLE "product_pricing_update_items"
      ADD CONSTRAINT "FK_product_pricing_update_items_update"
      FOREIGN KEY ("pricingUpdateId") REFERENCES "product_pricing_updates"("id")
      ON DELETE CASCADE ON UPDATE NO ACTION
    `);

    await queryRunner.query(`
      ALTER TABLE "product_pricing_update_items"
      ADD CONSTRAINT "FK_product_pricing_update_items_product"
      FOREIGN KEY ("productId") REFERENCES "products"("id")
      ON DELETE CASCADE ON UPDATE NO ACTION
    `);

    await queryRunner.query(`
      ALTER TABLE "product_pricing_update_items"
      ADD CONSTRAINT "FK_product_pricing_update_items_pricing"
      FOREIGN KEY ("productPricingId") REFERENCES "product_pricings"("id")
      ON DELETE CASCADE ON UPDATE NO ACTION
    `);

    await queryRunner.query(`
      ALTER TABLE "product_pricing_update_items"
      ADD CONSTRAINT "FK_product_pricing_update_items_uom"
      FOREIGN KEY ("uomId") REFERENCES "uoms"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "product_pricing_update_items" DROP CONSTRAINT "FK_product_pricing_update_items_uom"`,
    );
    await queryRunner.query(
      `ALTER TABLE "product_pricing_update_items" DROP CONSTRAINT "FK_product_pricing_update_items_pricing"`,
    );
    await queryRunner.query(
      `ALTER TABLE "product_pricing_update_items" DROP CONSTRAINT "FK_product_pricing_update_items_product"`,
    );
    await queryRunner.query(
      `ALTER TABLE "product_pricing_update_items" DROP CONSTRAINT "FK_product_pricing_update_items_update"`,
    );
    await queryRunner.query(
      `ALTER TABLE "product_pricing_updates" DROP CONSTRAINT "FK_product_pricing_updates_created_by"`,
    );
    await queryRunner.query(
      `ALTER TABLE "product_pricing_updates" DROP CONSTRAINT "FK_product_pricing_updates_business"`,
    );
    await queryRunner.query(`DROP TABLE "product_pricing_update_items"`);
    await queryRunner.query(`DROP TABLE "product_pricing_updates"`);
    await queryRunner.query(
      `DROP TYPE "public"."product_pricing_updates_status_enum"`,
    );
  }
}
