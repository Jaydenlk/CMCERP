import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateTaskSync1783280000000 implements MigrationInterface {
  name = "CreateTaskSync1783280000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."task_sync_status_enum" AS ENUM('pending', 'processing', 'succeeded', 'retry_wait', 'failed', 'conflicted', 'archived')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."sync_outbox_operation_enum" AS ENUM('upsert', 'archive')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."sync_run_scope_enum" AS ENUM('full', 'document', 'bitable')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."sync_run_source_enum" AS ENUM('erp', 'document', 'bitable', 'system')`,
    );

    await queryRunner.query(
      `CREATE TABLE "task_sync_bindings" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "taskId" uuid NOT NULL, "documentId" character varying(255), "wikiNodeToken" character varying(255), "bitableAppToken" character varying(255), "bitableTableId" character varying(255), "bitableRecordId" character varying(255), "erpVersion" integer NOT NULL DEFAULT 0, "documentVersion" integer NOT NULL DEFAULT 0, "bitableVersion" integer NOT NULL DEFAULT 0, "lastSuccessfulSyncAt" TIMESTAMP WITH TIME ZONE, "status" "public"."task_sync_status_enum" NOT NULL DEFAULT 'pending', "archivedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_task_sync_bindings_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_task_sync_bindings_task" ON "task_sync_bindings" ("taskId")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_task_sync_bindings_status" ON "task_sync_bindings" ("status")`,
    );

    await queryRunner.query(
      `CREATE TABLE "sync_outbox" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "bindingId" uuid NOT NULL, "taskId" uuid NOT NULL, "operation" "public"."sync_outbox_operation_enum" NOT NULL, "payload" jsonb NOT NULL, "idempotencyKey" character varying(255) NOT NULL, "attempts" integer NOT NULL DEFAULT 0, "nextAttemptAt" TIMESTAMP WITH TIME ZONE, "status" "public"."task_sync_status_enum" NOT NULL DEFAULT 'pending', "lastErrorSummary" character varying(500), "processedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_sync_outbox_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_sync_outbox_idempotency_key" ON "sync_outbox" ("idempotencyKey")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_sync_outbox_status_next_attempt" ON "sync_outbox" ("status", "nextAttemptAt")`,
    );

    await queryRunner.query(
      `CREATE TABLE "sync_runs" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "bindingId" uuid NOT NULL, "taskId" uuid NOT NULL, "scope" "public"."sync_run_scope_enum" NOT NULL, "source" "public"."sync_run_source_enum" NOT NULL, "status" "public"."task_sync_status_enum" NOT NULL DEFAULT 'pending', "attemptedCount" integer NOT NULL DEFAULT 0, "succeededCount" integer NOT NULL DEFAULT 0, "failedCount" integer NOT NULL DEFAULT 0, "conflictCount" integer NOT NULL DEFAULT 0, "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "finishedAt" TIMESTAMP WITH TIME ZONE, "errorSummary" character varying(500), CONSTRAINT "PK_sync_runs_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_sync_runs_binding_started" ON "sync_runs" ("bindingId", "startedAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_sync_runs_status" ON "sync_runs" ("status")`,
    );

    await queryRunner.query(
      `CREATE TABLE "sync_conflicts" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "bindingId" uuid NOT NULL, "taskId" uuid NOT NULL, "runId" uuid NOT NULL, "fieldName" character varying(255) NOT NULL, "erpValue" jsonb, "documentValue" jsonb, "bitableValue" jsonb, "erpVersion" integer NOT NULL, "documentVersion" integer NOT NULL, "bitableVersion" integer NOT NULL, "detectedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_sync_conflicts_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_sync_conflicts_incident" ON "sync_conflicts" ("bindingId", "fieldName", "erpVersion", "documentVersion", "bitableVersion")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_sync_conflicts_binding_detected" ON "sync_conflicts" ("bindingId", "detectedAt")`,
    );

    await queryRunner.query(
      `ALTER TABLE "task_sync_bindings" ADD CONSTRAINT "FK_task_sync_bindings_taskId" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD CONSTRAINT "FK_sync_outbox_bindingId" FOREIGN KEY ("bindingId") REFERENCES "task_sync_bindings"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD CONSTRAINT "FK_sync_outbox_taskId" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_runs" ADD CONSTRAINT "FK_sync_runs_bindingId" FOREIGN KEY ("bindingId") REFERENCES "task_sync_bindings"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_runs" ADD CONSTRAINT "FK_sync_runs_taskId" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_conflicts" ADD CONSTRAINT "FK_sync_conflicts_bindingId" FOREIGN KEY ("bindingId") REFERENCES "task_sync_bindings"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_conflicts" ADD CONSTRAINT "FK_sync_conflicts_taskId" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_conflicts" ADD CONSTRAINT "FK_sync_conflicts_runId" FOREIGN KEY ("runId") REFERENCES "sync_runs"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "sync_conflicts" DROP CONSTRAINT "FK_sync_conflicts_runId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_conflicts" DROP CONSTRAINT "FK_sync_conflicts_taskId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_conflicts" DROP CONSTRAINT "FK_sync_conflicts_bindingId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_runs" DROP CONSTRAINT "FK_sync_runs_taskId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_runs" DROP CONSTRAINT "FK_sync_runs_bindingId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "FK_sync_outbox_taskId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "FK_sync_outbox_bindingId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_sync_bindings" DROP CONSTRAINT "FK_task_sync_bindings_taskId"`,
    );

    await queryRunner.query(`DROP INDEX "public"."idx_sync_conflicts_binding_detected"`);
    await queryRunner.query(`DROP INDEX "public"."uq_sync_conflicts_incident"`);
    await queryRunner.query(`DROP TABLE "sync_conflicts"`);

    await queryRunner.query(`DROP INDEX "public"."idx_sync_outbox_status_next_attempt"`);
    await queryRunner.query(`DROP INDEX "public"."uq_sync_outbox_idempotency_key"`);
    await queryRunner.query(`DROP TABLE "sync_outbox"`);

    await queryRunner.query(`DROP INDEX "public"."idx_sync_runs_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_sync_runs_binding_started"`);
    await queryRunner.query(`DROP TABLE "sync_runs"`);

    await queryRunner.query(`DROP INDEX "public"."idx_task_sync_bindings_status"`);
    await queryRunner.query(`DROP INDEX "public"."uq_task_sync_bindings_task"`);
    await queryRunner.query(`DROP TABLE "task_sync_bindings"`);

    await queryRunner.query(`DROP TYPE "public"."sync_run_source_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_run_scope_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_outbox_operation_enum"`);
    await queryRunner.query(`DROP TYPE "public"."task_sync_status_enum"`);
  }
}
