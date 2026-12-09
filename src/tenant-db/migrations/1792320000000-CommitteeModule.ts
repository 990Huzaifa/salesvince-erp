import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Committee management tables + ledger reference types.
 * `transaction = false` because Postgres forbids using newly added enum
 * values (and older PG forbids ADD VALUE) inside the same transaction.
 */
export class CommitteeModule1792320000000 implements MigrationInterface {
  name = 'CommitteeModule1792320000000';

  transaction = false;

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."transactions_referencetype_enum" ADD VALUE IF NOT EXISTS 'COMMITTEE_RECEIPT_VOUCHER'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."transactions_referencetype_enum" ADD VALUE IF NOT EXISTS 'COMMITTEE_PAYMENT_VOUCHER'`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."committees_frequency_enum" AS ENUM('MONTHLY')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."committees_status_enum" AS ENUM('DRAFT', 'ACTIVE', 'PAYOUT_RECEIVED', 'SETTLEMENT_PENDING', 'COMPLETED', 'CANCELLED')`,
    );

    await queryRunner.query(`
      CREATE TABLE "committees" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "businessId" uuid NOT NULL,
        "committeeNumber" character varying NOT NULL,
        "committeeName" character varying NOT NULL,
        "committeeAmount" numeric(20,2) NOT NULL,
        "organizerName" character varying,
        "totalMembers" integer NOT NULL,
        "frequency" "public"."committees_frequency_enum" NOT NULL DEFAULT 'MONTHLY',
        "startDate" date NOT NULL,
        "expectedEndDate" date,
        "description" text,
        "committeeAccId" uuid NOT NULL,
        "status" "public"."committees_status_enum" NOT NULL DEFAULT 'DRAFT',
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "deletedAt" TIMESTAMP,
        CONSTRAINT "UQ_committees_committeeNumber" UNIQUE ("committeeNumber"),
        CONSTRAINT "PK_committees" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "committee_instalments" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "committeeId" uuid NOT NULL,
        "instalmentNumber" integer NOT NULL,
        "instalmentMonth" date NOT NULL,
        "dueDate" date,
        "instalmentAmount" numeric(20,2) NOT NULL,
        "remarks" text,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "deletedAt" TIMESTAMP,
        CONSTRAINT "PK_committee_instalments" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX "IDX_committee_instalments_committee_number"
      ON "committee_instalments" ("committeeId", "instalmentNumber")
    `);

    await queryRunner.query(`
      CREATE TABLE "committee_biddings" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "committeeId" uuid NOT NULL,
        "biddingMonth" date NOT NULL,
        "biddingDate" date NOT NULL,
        "winningParticipant" character varying NOT NULL,
        "committeeFaceValue" numeric(20,2) NOT NULL,
        "winningBidDeduction" numeric(20,2) NOT NULL DEFAULT '0',
        "netAmountReceived" numeric(20,2) NOT NULL,
        "remarks" text,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "deletedAt" TIMESTAMP,
        CONSTRAINT "PK_committee_biddings" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX "IDX_committee_biddings_committee_month"
      ON "committee_biddings" ("committeeId", "biddingMonth")
    `);

    await queryRunner.query(
      `CREATE TYPE "public"."committee_payment_vouchers_paymentmethod_enum" AS ENUM('CASH', 'CHEQUE', 'TRANSFER', 'ONLINE', 'OTHER')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."committee_payment_vouchers_status_enum" AS ENUM('PENDING', 'PAID', 'CANCELLED')`,
    );

    await queryRunner.query(`
      CREATE TABLE "committee_payment_vouchers" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "voucherNumber" character varying NOT NULL,
        "committeeId" uuid NOT NULL,
        "committeeInstalmentId" uuid NOT NULL,
        "accId" uuid NOT NULL,
        "paymentMethod" "public"."committee_payment_vouchers_paymentmethod_enum" NOT NULL,
        "chequeNumber" character varying,
        "chequeDate" TIMESTAMP,
        "paymentDate" TIMESTAMP NOT NULL,
        "paymentAmount" numeric(20,2) NOT NULL,
        "remarks" character varying,
        "createdBy" uuid,
        "status" "public"."committee_payment_vouchers_status_enum" NOT NULL DEFAULT 'PENDING',
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_committee_payment_vouchers_voucherNumber" UNIQUE ("voucherNumber"),
        CONSTRAINT "PK_committee_payment_vouchers" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(
      `CREATE TYPE "public"."committee_receipt_vouchers_paymentmethod_enum" AS ENUM('CASH', 'CHEQUE', 'TRANSFER', 'ONLINE', 'OTHER')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."committee_receipt_vouchers_status_enum" AS ENUM('PENDING', 'PAID', 'CANCELLED')`,
    );

    await queryRunner.query(`
      CREATE TABLE "committee_receipt_vouchers" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "voucherNumber" character varying NOT NULL,
        "committeeId" uuid NOT NULL,
        "committeeBiddingId" uuid NOT NULL,
        "accId" uuid NOT NULL,
        "paymentMethod" "public"."committee_receipt_vouchers_paymentmethod_enum" NOT NULL,
        "chequeNumber" character varying,
        "chequeDate" TIMESTAMP,
        "paymentDate" TIMESTAMP NOT NULL,
        "paymentAmount" numeric(20,2) NOT NULL,
        "remarks" character varying,
        "createdBy" uuid,
        "status" "public"."committee_receipt_vouchers_status_enum" NOT NULL DEFAULT 'PENDING',
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_committee_receipt_vouchers_voucherNumber" UNIQUE ("voucherNumber"),
        CONSTRAINT "PK_committee_receipt_vouchers" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      ALTER TABLE "committees"
      ADD CONSTRAINT "FK_committees_business"
      FOREIGN KEY ("businessId") REFERENCES "businesses"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
    await queryRunner.query(`
      ALTER TABLE "committees"
      ADD CONSTRAINT "FK_committees_committeeAcc"
      FOREIGN KEY ("committeeAccId") REFERENCES "chart_of_accounts"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);

    await queryRunner.query(`
      ALTER TABLE "committee_instalments"
      ADD CONSTRAINT "FK_committee_instalments_committee"
      FOREIGN KEY ("committeeId") REFERENCES "committees"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);

    await queryRunner.query(`
      ALTER TABLE "committee_biddings"
      ADD CONSTRAINT "FK_committee_biddings_committee"
      FOREIGN KEY ("committeeId") REFERENCES "committees"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);

    await queryRunner.query(`
      ALTER TABLE "committee_payment_vouchers"
      ADD CONSTRAINT "FK_committee_payment_vouchers_committee"
      FOREIGN KEY ("committeeId") REFERENCES "committees"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
    await queryRunner.query(`
      ALTER TABLE "committee_payment_vouchers"
      ADD CONSTRAINT "FK_committee_payment_vouchers_instalment"
      FOREIGN KEY ("committeeInstalmentId") REFERENCES "committee_instalments"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
    await queryRunner.query(`
      ALTER TABLE "committee_payment_vouchers"
      ADD CONSTRAINT "FK_committee_payment_vouchers_acc"
      FOREIGN KEY ("accId") REFERENCES "chart_of_accounts"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
    await queryRunner.query(`
      ALTER TABLE "committee_payment_vouchers"
      ADD CONSTRAINT "FK_committee_payment_vouchers_createdBy"
      FOREIGN KEY ("createdBy") REFERENCES "users"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);

    await queryRunner.query(`
      ALTER TABLE "committee_receipt_vouchers"
      ADD CONSTRAINT "FK_committee_receipt_vouchers_committee"
      FOREIGN KEY ("committeeId") REFERENCES "committees"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
    await queryRunner.query(`
      ALTER TABLE "committee_receipt_vouchers"
      ADD CONSTRAINT "FK_committee_receipt_vouchers_bidding"
      FOREIGN KEY ("committeeBiddingId") REFERENCES "committee_biddings"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
    await queryRunner.query(`
      ALTER TABLE "committee_receipt_vouchers"
      ADD CONSTRAINT "FK_committee_receipt_vouchers_acc"
      FOREIGN KEY ("accId") REFERENCES "chart_of_accounts"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
    await queryRunner.query(`
      ALTER TABLE "committee_receipt_vouchers"
      ADD CONSTRAINT "FK_committee_receipt_vouchers_createdBy"
      FOREIGN KEY ("createdBy") REFERENCES "users"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "committee_receipt_vouchers" DROP CONSTRAINT "FK_committee_receipt_vouchers_createdBy"`,
    );
    await queryRunner.query(
      `ALTER TABLE "committee_receipt_vouchers" DROP CONSTRAINT "FK_committee_receipt_vouchers_acc"`,
    );
    await queryRunner.query(
      `ALTER TABLE "committee_receipt_vouchers" DROP CONSTRAINT "FK_committee_receipt_vouchers_bidding"`,
    );
    await queryRunner.query(
      `ALTER TABLE "committee_receipt_vouchers" DROP CONSTRAINT "FK_committee_receipt_vouchers_committee"`,
    );

    await queryRunner.query(
      `ALTER TABLE "committee_payment_vouchers" DROP CONSTRAINT "FK_committee_payment_vouchers_createdBy"`,
    );
    await queryRunner.query(
      `ALTER TABLE "committee_payment_vouchers" DROP CONSTRAINT "FK_committee_payment_vouchers_acc"`,
    );
    await queryRunner.query(
      `ALTER TABLE "committee_payment_vouchers" DROP CONSTRAINT "FK_committee_payment_vouchers_instalment"`,
    );
    await queryRunner.query(
      `ALTER TABLE "committee_payment_vouchers" DROP CONSTRAINT "FK_committee_payment_vouchers_committee"`,
    );

    await queryRunner.query(
      `ALTER TABLE "committee_biddings" DROP CONSTRAINT "FK_committee_biddings_committee"`,
    );
    await queryRunner.query(
      `ALTER TABLE "committee_instalments" DROP CONSTRAINT "FK_committee_instalments_committee"`,
    );

    await queryRunner.query(
      `ALTER TABLE "committees" DROP CONSTRAINT "FK_committees_committeeAcc"`,
    );
    await queryRunner.query(
      `ALTER TABLE "committees" DROP CONSTRAINT "FK_committees_business"`,
    );

    await queryRunner.query(`DROP TABLE "committee_receipt_vouchers"`);
    await queryRunner.query(
      `DROP TYPE "public"."committee_receipt_vouchers_status_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."committee_receipt_vouchers_paymentmethod_enum"`,
    );

    await queryRunner.query(`DROP TABLE "committee_payment_vouchers"`);
    await queryRunner.query(
      `DROP TYPE "public"."committee_payment_vouchers_status_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."committee_payment_vouchers_paymentmethod_enum"`,
    );

    await queryRunner.query(
      `DROP INDEX "public"."IDX_committee_biddings_committee_month"`,
    );
    await queryRunner.query(`DROP TABLE "committee_biddings"`);

    await queryRunner.query(
      `DROP INDEX "public"."IDX_committee_instalments_committee_number"`,
    );
    await queryRunner.query(`DROP TABLE "committee_instalments"`);

    await queryRunner.query(`DROP TABLE "committees"`);
    await queryRunner.query(`DROP TYPE "public"."committees_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."committees_frequency_enum"`);

    // Postgres cannot easily remove values from transactions_referencetype_enum.
  }
}
