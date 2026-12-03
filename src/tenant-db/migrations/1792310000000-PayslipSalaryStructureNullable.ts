import { MigrationInterface, QueryRunner } from 'typeorm';

export class PayslipSalaryStructureNullable1792310000000
  implements MigrationInterface
{
  name = 'PayslipSalaryStructureNullable1792310000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payslips" ALTER COLUMN "employeeSalaryStructureId" DROP NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payslips" ALTER COLUMN "employeeSalaryStructureId" SET NOT NULL`,
    );
  }
}
