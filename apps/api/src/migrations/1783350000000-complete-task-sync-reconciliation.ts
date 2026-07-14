import { MigrationInterface, QueryRunner } from "typeorm";

export class CompleteTaskSyncReconciliation1783350000000
  implements MigrationInterface
{
  name = "CompleteTaskSyncReconciliation1783350000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `LOCK TABLE "task_sync_bindings", "sync_runs", "sync_outbox", "sync_snapshots", "sync_batches", "notification_rules", "notification_records" IN ACCESS EXCLUSIVE MODE`,
    );
    await queryRunner.query(
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM "sync_outbox" GROUP BY "runId"
           HAVING COUNT(DISTINCT "generation") > 1
         ) THEN
           RAISE EXCEPTION USING ERRCODE = '23514',
             MESSAGE = 'sync_run has multiple legacy outbox generations';
         END IF;
         IF EXISTS (
           SELECT 1
           FROM "sync_runs" AS run
           LEFT JOIN (
             SELECT "runId", MIN("generation") AS "generation"
             FROM "sync_outbox" GROUP BY "runId"
           ) AS outbox ON outbox."runId" = run."id"
           LEFT JOIN "sync_snapshots" AS snapshot
             ON snapshot."bindingId" = run."bindingId"
            AND snapshot."generation" = outbox."generation"
           WHERE outbox."generation" IS NULL OR snapshot."id" IS NULL
         ) THEN
           RAISE EXCEPTION USING ERRCODE = '23514',
             MESSAGE = 'sync_run candidate identity cannot be reconstructed';
         END IF;
         IF EXISTS (
           SELECT 1
           FROM "sync_runs" AS run
           JOIN "task_sync_bindings" AS binding ON binding."id" = run."bindingId"
           LEFT JOIN "sync_snapshots" AS accepted
             ON accepted."id" = binding."currentSnapshotId"
            AND accepted."bindingId" = binding."id"
            AND accepted."generation" = binding."currentGeneration"
           JOIN (
             SELECT "runId", MIN("generation") AS "generation"
             FROM "sync_outbox" GROUP BY "runId"
           ) AS candidate ON candidate."runId" = run."id"
           WHERE (binding."currentGeneration" > 0 AND accepted."id" IS NULL)
              OR binding."currentGeneration" >= candidate."generation"
         ) THEN
           RAISE EXCEPTION USING ERRCODE = '23514',
             MESSAGE = 'sync_run accepted base identity cannot be reconstructed';
         END IF;
       END $$`,
    );

    await queryRunner.query(`ALTER TABLE "sync_runs" ADD "baseGeneration" integer`);
    await queryRunner.query(`ALTER TABLE "sync_runs" ADD "candidateSnapshotId" uuid`);
    await queryRunner.query(`ALTER TABLE "sync_runs" ADD "candidateGeneration" integer`);
    await queryRunner.query(
      `UPDATE "sync_runs" AS run
       SET "baseGeneration" = binding."currentGeneration",
           "candidateSnapshotId" = snapshot."id",
           "candidateGeneration" = outbox."generation"
       FROM (
         SELECT "runId", MIN("generation") AS "generation"
         FROM "sync_outbox" GROUP BY "runId"
       ) AS outbox
       JOIN "sync_snapshots" AS snapshot
         ON snapshot."generation" = outbox."generation"
       JOIN "task_sync_bindings" AS binding
         ON binding."id" = snapshot."bindingId"
       WHERE run."id" = outbox."runId"
         AND binding."id" = run."bindingId"`,
    );
    await queryRunner.query(`ALTER TABLE "sync_runs" ALTER COLUMN "baseGeneration" SET NOT NULL`);
    await queryRunner.query(`ALTER TABLE "sync_runs" ALTER COLUMN "candidateSnapshotId" SET NOT NULL`);
    await queryRunner.query(`ALTER TABLE "sync_runs" ALTER COLUMN "candidateGeneration" SET NOT NULL`);
    await queryRunner.query(
      `ALTER TABLE "sync_runs" ADD CONSTRAINT "chk_sync_run_reconciliation_generations" CHECK (
        "baseGeneration" >= 0 AND "candidateGeneration" > 0
        AND "candidateGeneration" > "baseGeneration"
      )`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_sync_runs_reconciliation_identity"
       ON "sync_runs" ("id", "bindingId", "candidateGeneration")`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_runs" ADD CONSTRAINT "FK_sync_runs_candidate_snapshot_identity"
       FOREIGN KEY ("candidateSnapshotId", "bindingId", "candidateGeneration")
       REFERENCES "sync_snapshots"("id", "bindingId", "generation")
       ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP CONSTRAINT "FK_sync_outbox_run_binding"`);
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD CONSTRAINT "FK_sync_outbox_run_identity"
       FOREIGN KEY ("runId", "bindingId", "generation")
       REFERENCES "sync_runs"("id", "bindingId", "candidateGeneration")
       ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );

    await queryRunner.query(`ALTER TABLE "sync_batches" ADD "requestKey" character varying(255)`);
    await queryRunner.query(`UPDATE "sync_batches" SET "requestKey" = 'legacy:' || "id"::text`);
    await queryRunner.query(`ALTER TABLE "sync_batches" ALTER COLUMN "requestKey" SET NOT NULL`);
    await queryRunner.query(`ALTER TABLE "sync_batches" ADD "recoveredCount" integer NOT NULL DEFAULT 0`);
    await queryRunner.query(
      `ALTER TABLE "sync_batches" ADD CONSTRAINT "chk_sync_batch_request_key_nonblank"
       CHECK ("requestKey" !~ '^[[:space:]]*$')`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_batches" ADD CONSTRAINT "chk_sync_batch_recovered_count_nonnegative"
       CHECK ("recoveredCount" >= 0)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_sync_batches_request_key" ON "sync_batches" ("requestKey")`,
    );

    await queryRunner.query(
      `CREATE TYPE "notification_trigger_event_enum_178335_new" AS ENUM(
        'task_dispatched', 'task_accepted', 'task_due_soon', 'task_overdue',
        'task_review', 'task_reassigned', 'task_rework', 'handoff',
        'equipment_due', 'project_milestone', 'recruitment_result', 'duty_shift',
        'daily_digest', 'remind_report_to_requester', 'task_sync_incident',
        'task_sync_report'
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_rules" ALTER COLUMN "triggerEvent"
       TYPE "notification_trigger_event_enum_178335_new"
       USING "triggerEvent"::text::"notification_trigger_event_enum_178335_new"`,
    );
    await queryRunner.query(`DROP TYPE "notification_trigger_event_enum"`);
    await queryRunner.query(
      `ALTER TYPE "notification_trigger_event_enum_178335_new" RENAME TO "notification_trigger_event_enum"`,
    );
    await queryRunner.query(
      `INSERT INTO "notification_rules" (
        "triggerEvent", "recipientRoleScope", "channelsInOrder",
        "quietHoursRespected", "aggregationMode"
      ) VALUES ('task_sync_report', '{}', '{feishu}', false, 'realtime')
      ON CONFLICT ("triggerEvent") DO NOTHING`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `LOCK TABLE "task_sync_bindings", "sync_runs", "sync_outbox", "sync_snapshots", "sync_batches", "notification_rules", "notification_records" IN ACCESS EXCLUSIVE MODE`,
    );
    await queryRunner.query(
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1
           FROM "notification_rules" AS rule
           LEFT JOIN "notification_records" AS record ON record."ruleId" = rule."id"
           WHERE rule."triggerEvent" = 'task_sync_report'
             AND (
               record."id" IS NOT NULL
               OR rule."recipientRoleScope" <> '{}'::notification_recipient_role_enum[]
               OR rule."channelsInOrder" <> '{feishu}'::notification_channel_name_enum[]
               OR rule."quietHoursRespected" IS DISTINCT FROM false
               OR rule."aggregationMode"::text <> 'realtime'
             )
         ) OR EXISTS (
           SELECT 1
           FROM "sync_runs" AS run
           LEFT JOIN "task_sync_bindings" AS binding
             ON binding."id" = run."bindingId"
           WHERE binding."id" IS NULL
              OR binding."currentGeneration" IS DISTINCT FROM run."baseGeneration"
         ) OR EXISTS (
           SELECT 1 FROM "sync_batches"
           WHERE "requestKey" <> 'legacy:' || "id"::text OR "recoveredCount" <> 0
         ) THEN
           RAISE EXCEPTION USING ERRCODE = '23503',
             MESSAGE = 'production task sync reconciliation facts prevent schema downgrade';
         END IF;
       END $$`,
    );

    await queryRunner.query(`DELETE FROM "notification_rules" WHERE "triggerEvent" = 'task_sync_report'`);
    await queryRunner.query(
      `CREATE TYPE "notification_trigger_event_enum_178335_old" AS ENUM(
        'task_dispatched', 'task_accepted', 'task_due_soon', 'task_overdue',
        'task_review', 'task_reassigned', 'task_rework', 'handoff',
        'equipment_due', 'project_milestone', 'recruitment_result', 'duty_shift',
        'daily_digest', 'remind_report_to_requester', 'task_sync_incident'
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_rules" ALTER COLUMN "triggerEvent"
       TYPE "notification_trigger_event_enum_178335_old"
       USING "triggerEvent"::text::"notification_trigger_event_enum_178335_old"`,
    );
    await queryRunner.query(`DROP TYPE "notification_trigger_event_enum"`);
    await queryRunner.query(
      `ALTER TYPE "notification_trigger_event_enum_178335_old" RENAME TO "notification_trigger_event_enum"`,
    );

    await queryRunner.query(`DROP INDEX "uq_sync_batches_request_key"`);
    await queryRunner.query(`ALTER TABLE "sync_batches" DROP CONSTRAINT "chk_sync_batch_recovered_count_nonnegative"`);
    await queryRunner.query(`ALTER TABLE "sync_batches" DROP CONSTRAINT "chk_sync_batch_request_key_nonblank"`);
    await queryRunner.query(`ALTER TABLE "sync_batches" DROP COLUMN "recoveredCount"`);
    await queryRunner.query(`ALTER TABLE "sync_batches" DROP COLUMN "requestKey"`);

    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP CONSTRAINT "FK_sync_outbox_run_identity"`);
    await queryRunner.query(`ALTER TABLE "sync_runs" DROP CONSTRAINT "FK_sync_runs_candidate_snapshot_identity"`);
    await queryRunner.query(`DROP INDEX "uq_sync_runs_reconciliation_identity"`);
    await queryRunner.query(`ALTER TABLE "sync_runs" DROP CONSTRAINT "chk_sync_run_reconciliation_generations"`);
    await queryRunner.query(`ALTER TABLE "sync_runs" DROP COLUMN "candidateGeneration"`);
    await queryRunner.query(`ALTER TABLE "sync_runs" DROP COLUMN "candidateSnapshotId"`);
    await queryRunner.query(`ALTER TABLE "sync_runs" DROP COLUMN "baseGeneration"`);
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD CONSTRAINT "FK_sync_outbox_run_binding"
       FOREIGN KEY ("runId", "bindingId") REFERENCES "sync_runs"("id", "bindingId")
       ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }
}
