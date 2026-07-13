import { MigrationInterface, QueryRunner } from "typeorm";

export class UpgradeTaskSyncSnapshotIdentity1783320000000
  implements MigrationInterface
{
  name = "UpgradeTaskSyncSnapshotIdentity1783320000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `LOCK TABLE "task_sync_bindings", "sync_snapshots", "sync_outbox" IN ACCESS EXCLUSIVE MODE`,
    );
    await queryRunner.query(
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1
           FROM "task_sync_bindings" AS binding
           LEFT JOIN "sync_snapshots" AS snapshot
             ON snapshot."id" = binding."currentSnapshotId"
           WHERE binding."currentSnapshotId" IS NOT NULL
             AND (
               snapshot."id" IS NULL
               OR snapshot."bindingId" IS DISTINCT FROM binding."id"
               OR snapshot."generation" IS DISTINCT FROM binding."currentGeneration"
             )
         ) THEN
           RAISE EXCEPTION USING
             ERRCODE = '23514',
             MESSAGE = 'task_sync_bindings current snapshot identity does not match binding and generation';
         END IF;
       END $$`,
    );

    await queryRunner.query(
      `ALTER TABLE "task_sync_bindings" DROP CONSTRAINT IF EXISTS "FK_task_sync_bindings_currentSnapshotId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_sync_bindings" DROP CONSTRAINT IF EXISTS "FK_task_sync_bindings_currentSnapshotIdentity"`,
    );
    await queryRunner.query(
      `DO $$ BEGIN EXECUTE format('DROP INDEX IF EXISTS %I.%I', current_schema(), 'uq_sync_snapshots_identity'); END $$`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_sync_snapshots_identity" ON "sync_snapshots" ("id", "bindingId", "generation")`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_sync_bindings" ADD CONSTRAINT "FK_task_sync_bindings_currentSnapshotIdentity" FOREIGN KEY ("currentSnapshotId", "id", "currentGeneration") REFERENCES "sync_snapshots"("id", "bindingId", "generation") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );

    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_provider_receipt_safe"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD CONSTRAINT "chk_sync_outbox_provider_receipt_safe" CHECK ("providerReceipt" IS NULL OR (jsonb_typeof("providerReceipt") = 'object'::text AND ("providerReceipt" - 'resourceId' - 'revision') = '{}'::jsonb AND (NOT ("providerReceipt" ? 'resourceId') OR jsonb_typeof("providerReceipt"->'resourceId') = 'string'::text) AND (NOT ("providerReceipt" ? 'revision') OR (jsonb_typeof("providerReceipt"->'revision') = 'number'::text AND ("providerReceipt"->>'revision') ~ '^(0|[1-9][0-9]*)$'))))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `LOCK TABLE "task_sync_bindings", "sync_snapshots", "sync_outbox" IN ACCESS EXCLUSIVE MODE`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_provider_receipt_safe"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD CONSTRAINT "chk_sync_outbox_provider_receipt_safe" CHECK ("providerReceipt" IS NULL OR (jsonb_typeof("providerReceipt") = 'object' AND NOT ("providerReceipt" ?| ARRAY['body','secret'])))`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_sync_bindings" DROP CONSTRAINT "FK_task_sync_bindings_currentSnapshotIdentity"`,
    );
    await queryRunner.query(
      `DO $$ BEGIN EXECUTE format('DROP INDEX %I.%I', current_schema(), 'uq_sync_snapshots_identity'); END $$`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_sync_bindings" ADD CONSTRAINT "FK_task_sync_bindings_currentSnapshotId" FOREIGN KEY ("currentSnapshotId") REFERENCES "sync_snapshots"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }
}
