import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateTaskSync1783280000000 implements MigrationInterface {
  name = "CreateTaskSync1783280000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."task_sync_binding_status_enum" AS ENUM('active', 'conflicted', 'archived')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."sync_outbox_status_enum" AS ENUM('pending', 'processing', 'succeeded', 'retry_wait', 'failed', 'archived')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."sync_run_status_enum" AS ENUM('pending', 'processing', 'succeeded', 'failed', 'conflicted')`,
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
      `CREATE TABLE "task_sync_bindings" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "taskId" uuid NOT NULL, "documentId" character varying(255), "wikiNodeToken" character varying(255), "bitableAppToken" character varying(255), "bitableTableId" character varying(255), "bitableRecordId" character varying(255), "erpVersion" integer NOT NULL DEFAULT 0, "documentVersion" integer NOT NULL DEFAULT 0, "bitableVersion" integer NOT NULL DEFAULT 0, "lastSuccessfulSyncAt" TIMESTAMP WITH TIME ZONE, "status" "public"."task_sync_binding_status_enum" NOT NULL DEFAULT 'active', "archivedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "chk_task_sync_binding_versions_nonnegative" CHECK ("erpVersion" >= 0 AND "documentVersion" >= 0 AND "bitableVersion" >= 0), CONSTRAINT "chk_task_sync_binding_archive_time" CHECK (("status" = 'archived' AND "archivedAt" IS NOT NULL) OR ("status" <> 'archived' AND "archivedAt" IS NULL)), CONSTRAINT "PK_task_sync_bindings_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_task_sync_bindings_task" ON "task_sync_bindings" ("taskId")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_task_sync_bindings_status" ON "task_sync_bindings" ("status")`,
    );

    await queryRunner.query(
      `CREATE FUNCTION "public"."is_sync_outbox_string_array"(jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT jsonb_typeof($1) = 'array' AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements($1) AS item(value) WHERE jsonb_typeof(value) <> 'string') $$`,
    );

    await queryRunner.query(
      `CREATE TABLE "sync_outbox" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "bindingId" uuid NOT NULL, "operation" "public"."sync_outbox_operation_enum" NOT NULL, "payload" jsonb NOT NULL, "idempotencyKey" character varying(255) NOT NULL, "attempts" integer NOT NULL DEFAULT 0, "nextAttemptAt" TIMESTAMP WITH TIME ZONE, "status" "public"."sync_outbox_status_enum" NOT NULL DEFAULT 'pending', "lastErrorSummary" character varying(500), "processedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "chk_sync_outbox_attempts_nonnegative" CHECK ("attempts" >= 0), CONSTRAINT "chk_sync_outbox_payload_shape" CHECK (jsonb_typeof("payload") = 'object' AND ("payload" ? 'operation') AND ("payload" ? 'target') AND ("payload"->>'operation') IS NOT NULL AND ("payload"->>'target') IS NOT NULL AND ("payload"->>'operation') = "operation"::text AND ("payload"->>'target') IN ('document', 'bitable') AND (("operation" = 'upsert' AND ("payload" ? 'changedFields') AND "public"."is_sync_outbox_string_array"("payload"->'changedFields')) OR ("operation" = 'archive' AND NOT ("payload" ? 'changedFields')))), CONSTRAINT "chk_sync_outbox_retry_time" CHECK (("status" = 'retry_wait' AND "nextAttemptAt" IS NOT NULL) OR ("status" <> 'retry_wait' AND "nextAttemptAt" IS NULL)), CONSTRAINT "chk_sync_outbox_processed_time" CHECK (("status" IN ('succeeded', 'failed', 'archived') AND "processedAt" IS NOT NULL) OR ("status" NOT IN ('succeeded', 'failed', 'archived') AND "processedAt" IS NULL)), CONSTRAINT "PK_sync_outbox_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_sync_outbox_idempotency_key" ON "sync_outbox" ("idempotencyKey")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_sync_outbox_status_next_attempt" ON "sync_outbox" ("status", "nextAttemptAt")`,
    );

    await queryRunner.query(
      `CREATE TABLE "sync_runs" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "bindingId" uuid NOT NULL, "scope" "public"."sync_run_scope_enum" NOT NULL, "source" "public"."sync_run_source_enum" NOT NULL, "status" "public"."sync_run_status_enum" NOT NULL DEFAULT 'pending', "attemptedCount" integer NOT NULL DEFAULT 0, "succeededCount" integer NOT NULL DEFAULT 0, "failedCount" integer NOT NULL DEFAULT 0, "conflictCount" integer NOT NULL DEFAULT 0, "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "finishedAt" TIMESTAMP WITH TIME ZONE, "errorSummary" character varying(500), CONSTRAINT "chk_sync_run_counters_nonnegative" CHECK ("attemptedCount" >= 0 AND "succeededCount" >= 0 AND "failedCount" >= 0 AND "conflictCount" >= 0), CONSTRAINT "chk_sync_run_result_counts" CHECK ("succeededCount" + "failedCount" + "conflictCount" <= "attemptedCount"), CONSTRAINT "chk_sync_run_finished_time" CHECK (("status" IN ('pending', 'processing') AND "finishedAt" IS NULL) OR ("status" IN ('succeeded', 'failed', 'conflicted') AND "finishedAt" IS NOT NULL)), CONSTRAINT "PK_sync_runs_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_sync_runs_id_binding" ON "sync_runs" ("id", "bindingId")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_sync_runs_binding_started" ON "sync_runs" ("bindingId", "startedAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_sync_runs_status" ON "sync_runs" ("status")`,
    );

    await queryRunner.query(
      `CREATE TABLE "sync_conflicts" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "bindingId" uuid NOT NULL, "runId" uuid NOT NULL, "fieldName" character varying(255) NOT NULL, "erpValue" jsonb, "documentValue" jsonb, "bitableValue" jsonb, "erpVersion" integer NOT NULL, "documentVersion" integer NOT NULL, "bitableVersion" integer NOT NULL, "detectedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "chk_sync_conflict_versions_nonnegative" CHECK ("erpVersion" >= 0 AND "documentVersion" >= 0 AND "bitableVersion" >= 0), CONSTRAINT "PK_sync_conflicts_id" PRIMARY KEY ("id"))`,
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
      `ALTER TABLE "sync_runs" ADD CONSTRAINT "FK_sync_runs_bindingId" FOREIGN KEY ("bindingId") REFERENCES "task_sync_bindings"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_conflicts" ADD CONSTRAINT "FK_sync_conflicts_bindingId" FOREIGN KEY ("bindingId") REFERENCES "task_sync_bindings"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_conflicts" ADD CONSTRAINT "FK_sync_conflicts_run_binding" FOREIGN KEY ("runId", "bindingId") REFERENCES "sync_runs"("id", "bindingId") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );

    await queryRunner.query(
      `CREATE FUNCTION "public"."guard_sync_outbox_immutable_columns"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."bindingId" IS DISTINCT FROM OLD."bindingId" OR NEW."operation" IS DISTINCT FROM OLD."operation" OR NEW."payload" IS DISTINCT FROM OLD."payload" OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey" THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'sync_outbox immutable operation data cannot be updated'; END IF; RETURN NEW; END; $$`,
    );
    await queryRunner.query(
      `CREATE TRIGGER "trg_sync_outbox_immutable_columns" BEFORE UPDATE ON "sync_outbox" FOR EACH ROW EXECUTE FUNCTION "public"."guard_sync_outbox_immutable_columns"()`,
    );
    await queryRunner.query(
      `CREATE FUNCTION "public"."guard_sync_conflict_immutable_columns"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."bindingId" IS DISTINCT FROM OLD."bindingId" OR NEW."runId" IS DISTINCT FROM OLD."runId" OR NEW."fieldName" IS DISTINCT FROM OLD."fieldName" OR NEW."erpValue" IS DISTINCT FROM OLD."erpValue" OR NEW."documentValue" IS DISTINCT FROM OLD."documentValue" OR NEW."bitableValue" IS DISTINCT FROM OLD."bitableValue" OR NEW."erpVersion" IS DISTINCT FROM OLD."erpVersion" OR NEW."documentVersion" IS DISTINCT FROM OLD."documentVersion" OR NEW."bitableVersion" IS DISTINCT FROM OLD."bitableVersion" OR NEW."detectedAt" IS DISTINCT FROM OLD."detectedAt" THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'sync_conflict frozen snapshot cannot be updated'; END IF; RETURN NEW; END; $$`,
    );
    await queryRunner.query(
      `CREATE TRIGGER "trg_sync_conflict_immutable_columns" BEFORE UPDATE ON "sync_conflicts" FOR EACH ROW EXECUTE FUNCTION "public"."guard_sync_conflict_immutable_columns"()`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER "trg_sync_conflict_immutable_columns" ON "sync_conflicts"`,
    );
    await queryRunner.query(
      `DROP FUNCTION "public"."guard_sync_conflict_immutable_columns"()`,
    );
    await queryRunner.query(
      `DROP TRIGGER "trg_sync_outbox_immutable_columns" ON "sync_outbox"`,
    );
    await queryRunner.query(
      `DROP FUNCTION "public"."guard_sync_outbox_immutable_columns"()`,
    );

    await queryRunner.query(
      `ALTER TABLE "sync_conflicts" DROP CONSTRAINT "FK_sync_conflicts_run_binding"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_conflicts" DROP CONSTRAINT "FK_sync_conflicts_bindingId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_runs" DROP CONSTRAINT "FK_sync_runs_bindingId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "FK_sync_outbox_bindingId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_sync_bindings" DROP CONSTRAINT "FK_task_sync_bindings_taskId"`,
    );

    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_payload_shape"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_retry_time"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_processed_time"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_attempts_nonnegative"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_runs" DROP CONSTRAINT "chk_sync_run_finished_time"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_runs" DROP CONSTRAINT "chk_sync_run_result_counts"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_runs" DROP CONSTRAINT "chk_sync_run_counters_nonnegative"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_sync_bindings" DROP CONSTRAINT "chk_task_sync_binding_archive_time"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_sync_bindings" DROP CONSTRAINT "chk_task_sync_binding_versions_nonnegative"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_conflicts" DROP CONSTRAINT "chk_sync_conflict_versions_nonnegative"`,
    );

    await queryRunner.query(`DROP INDEX "public"."idx_sync_conflicts_binding_detected"`);
    await queryRunner.query(`DROP INDEX "public"."uq_sync_conflicts_incident"`);
    await queryRunner.query(`DROP TABLE "sync_conflicts"`);

    await queryRunner.query(`DROP INDEX "public"."idx_sync_outbox_status_next_attempt"`);
    await queryRunner.query(`DROP INDEX "public"."uq_sync_outbox_idempotency_key"`);
    await queryRunner.query(`DROP TABLE "sync_outbox"`);

    await queryRunner.query(`DROP INDEX "public"."idx_sync_runs_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_sync_runs_binding_started"`);
    await queryRunner.query(`DROP INDEX "public"."uq_sync_runs_id_binding"`);
    await queryRunner.query(`DROP TABLE "sync_runs"`);

    await queryRunner.query(`DROP INDEX "public"."idx_task_sync_bindings_status"`);
    await queryRunner.query(`DROP INDEX "public"."uq_task_sync_bindings_task"`);
    await queryRunner.query(`DROP TABLE "task_sync_bindings"`);

    await queryRunner.query(
      `DROP FUNCTION "public"."is_sync_outbox_string_array"(jsonb)`,
    );

    await queryRunner.query(`DROP TYPE "public"."sync_run_source_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_run_scope_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_outbox_operation_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_run_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_outbox_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."task_sync_binding_status_enum"`);
  }
}
