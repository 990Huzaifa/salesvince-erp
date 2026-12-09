import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Receipt vouchers link by committee only — drop bidding FK/column.
 */
export class RemoveCommitteeReceiptBidding1792340000000
  implements MigrationInterface
{
  name = 'RemoveCommitteeReceiptBidding1792340000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "committee_receipt_vouchers" DROP CONSTRAINT "FK_committee_receipt_vouchers_bidding"`,
    );
    await queryRunner.query(
      `ALTER TABLE "committee_receipt_vouchers" DROP COLUMN "committeeBiddingId"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "committee_receipt_vouchers" ADD "committeeBiddingId" uuid NOT NULL`,
    );
    await queryRunner.query(`
      ALTER TABLE "committee_receipt_vouchers"
      ADD CONSTRAINT "FK_committee_receipt_vouchers_bidding"
      FOREIGN KEY ("committeeBiddingId") REFERENCES "committee_biddings"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION
    `);
  }
}
