import { MigrationInterface, QueryRunner } from 'typeorm';

export class DeliveryNoteDocumentType1793442000000 implements MigrationInterface {
  name = 'DeliveryNoteDocumentType1793442000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."document_template_items_documenttype_enum" ADD VALUE IF NOT EXISTS 'DELIVERY_NOTE'`,
    );
  }

  public async down(): Promise<void> {
    // PostgreSQL cannot drop a single enum value without recreating the type.
  }
}
