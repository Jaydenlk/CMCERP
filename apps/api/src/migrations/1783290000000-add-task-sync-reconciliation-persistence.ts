import { MigrationInterface, QueryRunner } from "typeorm";

export class AddTaskSyncReconciliationPersistence1783290000000 implements MigrationInterface {
  name = "AddTaskSyncReconciliationPersistence1783290000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TYPE "public"."sync_batch_source_enum" AS ENUM('cron', 'manual', 'bot')`);
    await queryRunner.query(`CREATE TYPE "public"."sync_batch_scope_enum" AS ENUM('all', 'task')`);
    await queryRunner.query(`CREATE TYPE "public"."sync_batch_status_enum" AS ENUM('pending', 'processing', 'succeeded', 'failed', 'conflicted')`);
    await queryRunner.query(`CREATE TYPE "public"."sync_incident_type_enum" AS ENUM('conflict', 'permission_denied', 'missing_document', 'missing_bitable_record', 'external_failure', 'system_failure')`);
    await queryRunner.query(`CREATE TYPE "public"."sync_incident_severity_enum" AS ENUM('warning', 'critical')`);
    await queryRunner.query(`CREATE TYPE "public"."sync_incident_status_enum" AS ENUM('open', 'recovered', 'resolved')`);
    await queryRunner.query(`CREATE TYPE "public"."sync_conflict_resolution_decision_enum" AS ENUM('choose_source', 'manual')`);
    await queryRunner.query(`CREATE TYPE "public"."sync_conflict_resolution_chosen_source_enum" AS ENUM('erp', 'document', 'bitable')`);

    await queryRunner.query(`CREATE TABLE "sync_snapshots" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "bindingId" uuid NOT NULL, "generation" integer NOT NULL, "normalizedFields" jsonb NOT NULL, "documentBodySnapshot" text, "bodySha256" character varying(64), "erpVersion" integer NOT NULL, "documentRevision" integer NOT NULL, "bitableFingerprint" character varying(64) NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "chk_sync_snapshot_generation_positive" CHECK ("generation" > 0), CONSTRAINT "chk_sync_snapshot_versions_nonnegative" CHECK ("erpVersion" >= 0 AND "documentRevision" >= 0), CONSTRAINT "chk_sync_snapshot_document_body_pair" CHECK (("documentBodySnapshot" IS NULL) = ("bodySha256" IS NULL)), CONSTRAINT "chk_sync_snapshot_normalized_fields_shape" CHECK (jsonb_typeof("normalizedFields") = 'object' AND "normalizedFields"->>'schemaVersion' = '1' AND jsonb_typeof("normalizedFields"->'fields') = 'object'), CONSTRAINT "chk_sync_snapshot_hashes_sha256" CHECK (("bodySha256" IS NULL OR "bodySha256" ~ '^[0-9a-f]{64}$') AND "bitableFingerprint" ~ '^[0-9a-f]{64}$'), CONSTRAINT "PK_sync_snapshots_id" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_sync_snapshots_binding_generation" ON "sync_snapshots" ("bindingId", "generation")`);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_sync_snapshots_identity" ON "sync_snapshots" ("id", "bindingId", "generation")`);
    await queryRunner.query(`ALTER TABLE "sync_snapshots" ADD CONSTRAINT "FK_sync_snapshots_bindingId" FOREIGN KEY ("bindingId") REFERENCES "task_sync_bindings"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);

    await queryRunner.query(`CREATE TABLE "sync_batches" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "source" "public"."sync_batch_source_enum" NOT NULL, "scope" "public"."sync_batch_scope_enum" NOT NULL, "scopeTaskId" uuid, "status" "public"."sync_batch_status_enum" NOT NULL DEFAULT 'pending', "scannedCount" integer NOT NULL DEFAULT 0, "succeededCount" integer NOT NULL DEFAULT 0, "failedCount" integer NOT NULL DEFAULT 0, "conflictedCount" integer NOT NULL DEFAULT 0, "orphanDocumentsCount" integer NOT NULL DEFAULT 0, "missingBitableRecordsCount" integer NOT NULL DEFAULT 0, "missingBindingsCount" integer NOT NULL DEFAULT 0, "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "finishedAt" TIMESTAMP WITH TIME ZONE, "summary" character varying(500), CONSTRAINT "chk_sync_batch_scope_task" CHECK (("scope" = 'all' AND "scopeTaskId" IS NULL) OR ("scope" = 'task' AND "scopeTaskId" IS NOT NULL)), CONSTRAINT "chk_sync_batch_counters_nonnegative" CHECK ("scannedCount" >= 0 AND "succeededCount" >= 0 AND "failedCount" >= 0 AND "conflictedCount" >= 0 AND "orphanDocumentsCount" >= 0 AND "missingBitableRecordsCount" >= 0 AND "missingBindingsCount" >= 0), CONSTRAINT "chk_sync_batch_finished_time" CHECK (("status" IN ('pending','processing') AND "finishedAt" IS NULL) OR ("status" IN ('succeeded','failed','conflicted') AND "finishedAt" IS NOT NULL)), CONSTRAINT "PK_sync_batches_id" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE INDEX "idx_sync_batches_status_started" ON "sync_batches" ("status", "startedAt")`);
    await queryRunner.query(`ALTER TABLE "sync_batches" ADD CONSTRAINT "FK_sync_batches_scopeTaskId" FOREIGN KEY ("scopeTaskId") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);

    await queryRunner.query(`CREATE TABLE "sync_incidents" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "incidentKey" character varying(255) NOT NULL, "type" "public"."sync_incident_type_enum" NOT NULL, "severity" "public"."sync_incident_severity_enum" NOT NULL, "status" "public"."sync_incident_status_enum" NOT NULL DEFAULT 'open', "bindingId" uuid, "runId" uuid, "batchId" uuid, "fieldName" character varying(255), "affectedMemberIds" uuid array NOT NULL DEFAULT '{}'::uuid[], "editorMemberIds" uuid array NOT NULL DEFAULT '{}'::uuid[], "firstSeenAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "lastSeenAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "recoveredAt" TIMESTAMP WITH TIME ZONE, "summary" character varying(500) NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "chk_sync_incident_seen_order" CHECK ("lastSeenAt" >= "firstSeenAt"), CONSTRAINT "chk_sync_incident_recovered_time" CHECK (("status" = 'recovered' AND "recoveredAt" IS NOT NULL) OR ("status" <> 'recovered' AND "recoveredAt" IS NULL)), CONSTRAINT "PK_sync_incidents_id" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_sync_incidents_incident_key" ON "sync_incidents" ("incidentKey")`);
    await queryRunner.query(`CREATE INDEX "idx_sync_incidents_status_last_seen" ON "sync_incidents" ("status", "lastSeenAt")`);

    await queryRunner.query(`CREATE TABLE "sync_conflict_resolutions" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "conflictId" uuid NOT NULL, "decision" "public"."sync_conflict_resolution_decision_enum" NOT NULL, "chosenSource" "public"."sync_conflict_resolution_chosen_source_enum", "resolvedValue" jsonb NOT NULL, "resolvedByMemberId" uuid NOT NULL, "resolvedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "chk_sync_conflict_resolution_decision_source" CHECK (("decision" = 'manual' AND "chosenSource" IS NULL) OR ("decision" = 'choose_source' AND "chosenSource" IS NOT NULL)), CONSTRAINT "PK_sync_conflict_resolutions_id" PRIMARY KEY ("id"))`);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_sync_conflict_resolutions_conflict" ON "sync_conflict_resolutions" ("conflictId")`);

    await queryRunner.query(`LOCK TABLE "sync_outbox" IN ACCESS EXCLUSIVE MODE`);
    await queryRunner.query(`DO $$ BEGIN IF EXISTS (SELECT 1 FROM "sync_outbox") THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'sync_outbox must be empty before reconciliation persistence migration'; END IF; END $$`);
    await queryRunner.query(`ALTER TABLE "task_sync_bindings" ADD "currentSnapshotId" uuid`);
    await queryRunner.query(`ALTER TABLE "task_sync_bindings" ADD "currentGeneration" integer NOT NULL DEFAULT 0`);
    await queryRunner.query(`ALTER TABLE "sync_runs" ADD "batchId" uuid`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD "runId" uuid NOT NULL`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD "generation" integer NOT NULL`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD "desiredPatch" jsonb NOT NULL`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD "expectedTargetVersionOrFingerprint" character varying(255)`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD "leaseUntil" TIMESTAMP WITH TIME ZONE`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD "claimedBy" character varying(100)`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD "providerReceipt" jsonb`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD "providerRequestId" character varying(255)`);
    await queryRunner.query(`ALTER TABLE "notification_records" ADD "deduplicationKey" character varying(255)`);

    await queryRunner.query(`ALTER TABLE "task_sync_bindings" ADD CONSTRAINT "chk_task_sync_binding_snapshot_generation" CHECK (("currentGeneration" = 0 AND "currentSnapshotId" IS NULL) OR ("currentGeneration" > 0 AND "currentSnapshotId" IS NOT NULL))`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD CONSTRAINT "chk_sync_outbox_generation_positive" CHECK ("generation" > 0)`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD CONSTRAINT "chk_sync_outbox_desired_patch_shape" CHECK (jsonb_typeof("desiredPatch") = 'object')`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD CONSTRAINT "chk_sync_outbox_lease" CHECK (("status" = 'processing' AND "leaseUntil" IS NOT NULL AND "claimedBy" IS NOT NULL) OR ("status" <> 'processing' AND "leaseUntil" IS NULL AND "claimedBy" IS NULL))`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD CONSTRAINT "chk_sync_outbox_provider_receipt_safe" CHECK ("providerReceipt" IS NULL OR (jsonb_typeof("providerReceipt") = 'object'::text AND ("providerReceipt" - 'resourceId' - 'revision') = '{}'::jsonb AND (NOT ("providerReceipt" ? 'resourceId') OR jsonb_typeof("providerReceipt"->'resourceId') = 'string'::text) AND (NOT ("providerReceipt" ? 'revision') OR (jsonb_typeof("providerReceipt"->'revision') = 'number'::text AND ("providerReceipt"->>'revision') ~ '^(0|[1-9][0-9]*)$'))))`);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_notification_records_deduplication_key" ON "notification_records" ("deduplicationKey") WHERE "deduplicationKey" IS NOT NULL`);
    await queryRunner.query(`ALTER TABLE "sync_runs" ADD CONSTRAINT "FK_sync_runs_batchId" FOREIGN KEY ("batchId") REFERENCES "sync_batches"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" ADD CONSTRAINT "FK_sync_outbox_runId" FOREIGN KEY ("runId") REFERENCES "sync_runs"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "sync_incidents" ADD CONSTRAINT "FK_sync_incidents_bindingId" FOREIGN KEY ("bindingId") REFERENCES "task_sync_bindings"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "sync_incidents" ADD CONSTRAINT "FK_sync_incidents_runId" FOREIGN KEY ("runId") REFERENCES "sync_runs"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "sync_incidents" ADD CONSTRAINT "FK_sync_incidents_batchId" FOREIGN KEY ("batchId") REFERENCES "sync_batches"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "sync_conflict_resolutions" ADD CONSTRAINT "FK_sync_conflict_resolutions_conflictId" FOREIGN KEY ("conflictId") REFERENCES "sync_conflicts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "sync_conflict_resolutions" ADD CONSTRAINT "FK_sync_conflict_resolutions_resolvedByMemberId" FOREIGN KEY ("resolvedByMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    await queryRunner.query(`ALTER TABLE "task_sync_bindings" ADD CONSTRAINT "FK_task_sync_bindings_currentSnapshotIdentity" FOREIGN KEY ("currentSnapshotId", "id", "currentGeneration") REFERENCES "sync_snapshots"("id", "bindingId", "generation") ON DELETE RESTRICT ON UPDATE NO ACTION`);

    await queryRunner.query(`DROP TRIGGER "trg_sync_outbox_immutable_columns" ON "sync_outbox"`);
    await queryRunner.query(`DROP FUNCTION "public"."guard_sync_outbox_immutable_columns"()`);
    await queryRunner.query(`CREATE FUNCTION "public"."guard_sync_outbox_immutable_columns"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."bindingId" IS DISTINCT FROM OLD."bindingId" OR NEW."runId" IS DISTINCT FROM OLD."runId" OR NEW."generation" IS DISTINCT FROM OLD."generation" OR NEW."desiredPatch" IS DISTINCT FROM OLD."desiredPatch" OR NEW."expectedTargetVersionOrFingerprint" IS DISTINCT FROM OLD."expectedTargetVersionOrFingerprint" OR NEW."operation" IS DISTINCT FROM OLD."operation" OR NEW."payload" IS DISTINCT FROM OLD."payload" OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey" THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'sync_outbox immutable operation data cannot be updated'; END IF; RETURN NEW; END; $$`);
    await queryRunner.query(`CREATE TRIGGER "trg_sync_outbox_immutable_columns" BEFORE UPDATE ON "sync_outbox" FOR EACH ROW EXECUTE FUNCTION "public"."guard_sync_outbox_immutable_columns"()`);
    await queryRunner.query(`CREATE FUNCTION "public"."guard_sync_snapshot_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'sync_snapshot is append-only'; END; $$`);
    await queryRunner.query(`CREATE TRIGGER "trg_sync_snapshot_immutable" BEFORE UPDATE ON "sync_snapshots" FOR EACH ROW EXECUTE FUNCTION "public"."guard_sync_snapshot_immutable"()`);
    await queryRunner.query(`CREATE FUNCTION "public"."guard_sync_conflict_resolution_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'sync_conflict_resolution is append-only'; END; $$`);
    await queryRunner.query(`CREATE TRIGGER "trg_sync_conflict_resolution_immutable" BEFORE UPDATE ON "sync_conflict_resolutions" FOR EACH ROW EXECUTE FUNCTION "public"."guard_sync_conflict_resolution_immutable"()`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER "trg_sync_conflict_resolution_immutable" ON "sync_conflict_resolutions"`);
    await queryRunner.query(`DROP FUNCTION "public"."guard_sync_conflict_resolution_immutable"()`);
    await queryRunner.query(`DROP TRIGGER "trg_sync_snapshot_immutable" ON "sync_snapshots"`);
    await queryRunner.query(`DROP FUNCTION "public"."guard_sync_snapshot_immutable"()`);
    await queryRunner.query(`DROP TRIGGER "trg_sync_outbox_immutable_columns" ON "sync_outbox"`);
    await queryRunner.query(`DROP FUNCTION "public"."guard_sync_outbox_immutable_columns"()`);
    await queryRunner.query(`CREATE FUNCTION "public"."guard_sync_outbox_immutable_columns"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."bindingId" IS DISTINCT FROM OLD."bindingId" OR NEW."operation" IS DISTINCT FROM OLD."operation" OR NEW."payload" IS DISTINCT FROM OLD."payload" OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey" THEN RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'sync_outbox immutable operation data cannot be updated'; END IF; RETURN NEW; END; $$`);
    await queryRunner.query(`CREATE TRIGGER "trg_sync_outbox_immutable_columns" BEFORE UPDATE ON "sync_outbox" FOR EACH ROW EXECUTE FUNCTION "public"."guard_sync_outbox_immutable_columns"()`);

    await queryRunner.query(`ALTER TABLE "task_sync_bindings" DROP CONSTRAINT "FK_task_sync_bindings_currentSnapshotIdentity"`);
    await queryRunner.query(`ALTER TABLE "sync_conflict_resolutions" DROP CONSTRAINT "FK_sync_conflict_resolutions_resolvedByMemberId"`);
    await queryRunner.query(`ALTER TABLE "sync_conflict_resolutions" DROP CONSTRAINT "FK_sync_conflict_resolutions_conflictId"`);
    await queryRunner.query(`ALTER TABLE "sync_incidents" DROP CONSTRAINT "FK_sync_incidents_batchId"`);
    await queryRunner.query(`ALTER TABLE "sync_incidents" DROP CONSTRAINT "FK_sync_incidents_runId"`);
    await queryRunner.query(`ALTER TABLE "sync_incidents" DROP CONSTRAINT "FK_sync_incidents_bindingId"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP CONSTRAINT "FK_sync_outbox_runId"`);
    await queryRunner.query(`ALTER TABLE "sync_runs" DROP CONSTRAINT "FK_sync_runs_batchId"`);
    await queryRunner.query(`DROP INDEX "public"."uq_notification_records_deduplication_key"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_provider_receipt_safe"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_lease"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_desired_patch_shape"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_generation_positive"`);
    await queryRunner.query(`ALTER TABLE "task_sync_bindings" DROP CONSTRAINT "chk_task_sync_binding_snapshot_generation"`);
    await queryRunner.query(`ALTER TABLE "notification_records" DROP COLUMN "deduplicationKey"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP COLUMN "providerRequestId"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP COLUMN "providerReceipt"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP COLUMN "claimedBy"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP COLUMN "leaseUntil"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP COLUMN "expectedTargetVersionOrFingerprint"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP COLUMN "desiredPatch"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP COLUMN "generation"`);
    await queryRunner.query(`ALTER TABLE "sync_outbox" DROP COLUMN "runId"`);
    await queryRunner.query(`ALTER TABLE "sync_runs" DROP COLUMN "batchId"`);
    await queryRunner.query(`ALTER TABLE "task_sync_bindings" DROP COLUMN "currentGeneration"`);
    await queryRunner.query(`ALTER TABLE "task_sync_bindings" DROP COLUMN "currentSnapshotId"`);

    await queryRunner.query(`DROP TABLE "sync_conflict_resolutions"`);
    await queryRunner.query(`DROP INDEX "public"."idx_sync_incidents_status_last_seen"`);
    await queryRunner.query(`DROP INDEX "public"."uq_sync_incidents_incident_key"`);
    await queryRunner.query(`DROP TABLE "sync_incidents"`);
    await queryRunner.query(`ALTER TABLE "sync_batches" DROP CONSTRAINT "FK_sync_batches_scopeTaskId"`);
    await queryRunner.query(`DROP INDEX "public"."idx_sync_batches_status_started"`);
    await queryRunner.query(`DROP TABLE "sync_batches"`);
    await queryRunner.query(`ALTER TABLE "sync_snapshots" DROP CONSTRAINT "FK_sync_snapshots_bindingId"`);
    await queryRunner.query(`DROP INDEX "public"."uq_sync_snapshots_identity"`);
    await queryRunner.query(`DROP INDEX "public"."uq_sync_snapshots_binding_generation"`);
    await queryRunner.query(`DROP TABLE "sync_snapshots"`);

    await queryRunner.query(`DROP TYPE "public"."sync_conflict_resolution_chosen_source_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_conflict_resolution_decision_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_incident_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_incident_severity_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_incident_type_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_batch_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_batch_scope_enum"`);
    await queryRunner.query(`DROP TYPE "public"."sync_batch_source_enum"`);
  }
}
