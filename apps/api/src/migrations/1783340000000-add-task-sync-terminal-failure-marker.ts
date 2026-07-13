import { MigrationInterface, QueryRunner } from "typeorm";

export class AddTaskSyncTerminalFailureMarker1783340000000
  implements MigrationInterface
{
  name = "AddTaskSyncTerminalFailureMarker1783340000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD "terminalFailureReportedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_sync_outbox_unreported_terminal_failure" ON "sync_outbox" ("processedAt", "createdAt", "id") WHERE "status" = 'failed' AND "terminalFailureReportedAt" IS NULL`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."idx_sync_outbox_unreported_terminal_failure"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP COLUMN "terminalFailureReportedAt"`,
    );
  }
}
