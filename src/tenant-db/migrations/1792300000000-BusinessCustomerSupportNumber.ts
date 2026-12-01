import { MigrationInterface, QueryRunner } from 'typeorm';

export class BusinessCustomerSupportNumber1792300000000
  implements MigrationInterface
{
  name = 'BusinessCustomerSupportNumber1792300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "businesses" ADD "customerSupportNumber" character varying(50)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "businesses" DROP COLUMN "customerSupportNumber"`,
    );
  }
}
