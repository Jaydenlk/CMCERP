import "reflect-metadata";
import { getMetadataArgsStorage } from "typeorm";
import type { QueryRunner } from "typeorm";
import { SyncSnapshot } from "./entities/sync-snapshot.entity";
import { SyncBatch } from "./entities/sync-batch.entity";
import { SyncIncident } from "./entities/sync-incident.entity";
import { SyncConflictResolution } from "./entities/sync-conflict-resolution.entity";
import { AddTaskSyncReconciliationPersistence1783290000000 } from "../../migrations/1783290000000-add-task-sync-reconciliation-persistence";
import { TaskSyncBinding } from "./entities/task-sync-binding.entity";
import { SyncRun } from "./entities/sync-run.entity";
import { SyncOutbox } from "./entities/sync-outbox.entity";
import { NotificationRecord } from "../notification/entities/notification-record.entity";

type EntityClass = new () => object;
class RecordingQueryRunner {
  readonly statements: string[] = [];
  async query(sql: string): Promise<unknown[]> { this.statements.push(sql); return []; }
}

function metadataColumn(target: EntityClass, property: string) {
  const result = getMetadataArgsStorage().columns.find((item) => item.target === target && item.propertyName === property);
  expect(result).toBeDefined();
  return result!;
}

describe("TaskSync reconciliation persistence", () => {
  it.each([
    [SyncSnapshot, "sync_snapshots"],
    [SyncBatch, "sync_batches"],
    [SyncIncident, "sync_incidents"],
    [SyncConflictResolution, "sync_conflict_resolutions"],
  ] as const)("registers %p as %s", (target, name) => {
    expect(getMetadataArgsStorage().tables.find((table) => table.target === target)?.name).toBe(name);
  });

  it("records a real additive migration", async () => {
    const runner = new RecordingQueryRunner();
    await new AddTaskSyncReconciliationPersistence1783290000000().up(runner as QueryRunner);
    expect(runner.statements.some((sql) => sql.includes('CREATE TABLE "sync_snapshots"'))).toBe(true);
  });

  const columnCases: ReadonlyArray<readonly [EntityClass, string, string, boolean]> = [
    [SyncSnapshot, "id", "uuid", false], [SyncSnapshot, "bindingId", "uuid", false],
    [SyncSnapshot, "generation", "int", false], [SyncSnapshot, "normalizedFields", "jsonb", false],
    [SyncSnapshot, "documentBodySnapshot", "text", true], [SyncSnapshot, "bodySha256", "varchar", true],
    [SyncSnapshot, "erpVersion", "int", false], [SyncSnapshot, "documentRevision", "int", false],
    [SyncSnapshot, "bitableFingerprint", "varchar", false], [SyncSnapshot, "createdAt", "timestamptz", false],
    [SyncBatch, "id", "uuid", false], [SyncBatch, "source", "enum", false], [SyncBatch, "scope", "enum", false],
    [SyncBatch, "scopeTaskId", "uuid", true], [SyncBatch, "status", "enum", false],
    [SyncBatch, "scannedCount", "int", false], [SyncBatch, "succeededCount", "int", false],
    [SyncBatch, "failedCount", "int", false], [SyncBatch, "conflictedCount", "int", false],
    [SyncBatch, "orphanDocumentsCount", "int", false], [SyncBatch, "missingBitableRecordsCount", "int", false],
    [SyncBatch, "missingBindingsCount", "int", false], [SyncBatch, "startedAt", "timestamptz", false],
    [SyncBatch, "finishedAt", "timestamptz", true], [SyncBatch, "summary", "varchar", true],
    [SyncIncident, "id", "uuid", false], [SyncIncident, "incidentKey", "varchar", false],
    [SyncIncident, "type", "enum", false], [SyncIncident, "severity", "enum", false], [SyncIncident, "status", "enum", false],
    [SyncIncident, "bindingId", "uuid", true], [SyncIncident, "runId", "uuid", true], [SyncIncident, "batchId", "uuid", true],
    [SyncIncident, "fieldName", "varchar", true], [SyncIncident, "affectedMemberIds", "uuid", false],
    [SyncIncident, "editorMemberIds", "uuid", false], [SyncIncident, "firstSeenAt", "timestamptz", false],
    [SyncIncident, "lastSeenAt", "timestamptz", false], [SyncIncident, "recoveredAt", "timestamptz", true],
    [SyncIncident, "summary", "varchar", false], [SyncIncident, "createdAt", "timestamptz", false], [SyncIncident, "updatedAt", "timestamptz", false],
    [SyncConflictResolution, "id", "uuid", false], [SyncConflictResolution, "conflictId", "uuid", false],
    [SyncConflictResolution, "decision", "enum", false], [SyncConflictResolution, "chosenSource", "enum", true],
    [SyncConflictResolution, "resolvedValue", "jsonb", false], [SyncConflictResolution, "resolvedByMemberId", "uuid", false],
    [SyncConflictResolution, "resolvedAt", "timestamptz", false],
    [TaskSyncBinding, "currentSnapshotId", "uuid", true], [TaskSyncBinding, "currentGeneration", "int", false],
    [SyncRun, "batchId", "uuid", true], [SyncOutbox, "runId", "uuid", false], [SyncOutbox, "generation", "int", false],
    [SyncOutbox, "desiredPatch", "jsonb", false], [SyncOutbox, "expectedTargetVersionOrFingerprint", "varchar", true],
    [SyncOutbox, "leaseUntil", "timestamptz", true], [SyncOutbox, "claimedBy", "varchar", true],
    [SyncOutbox, "providerReceipt", "jsonb", true], [SyncOutbox, "providerRequestId", "varchar", true],
    [NotificationRecord, "deduplicationKey", "varchar", true],
  ];

  it.each(columnCases)("maps %p.%s to %s nullable=%s", (target, property, type, nullable) => {
    const options = metadataColumn(target, property).options;
    expect(options.type).toBe(type);
    expect(options.nullable ?? false).toBe(nullable);
  });

  const namedMetadataCases: ReadonlyArray<readonly ["check" | "index", EntityClass, string]> = [
    ["check", SyncSnapshot, "chk_sync_snapshot_generation_positive"],
    ["check", SyncSnapshot, "chk_sync_snapshot_versions_nonnegative"],
    ["check", SyncSnapshot, "chk_sync_snapshot_document_body_pair"],
    ["check", SyncSnapshot, "chk_sync_snapshot_normalized_fields_shape"],
    ["check", SyncSnapshot, "chk_sync_snapshot_hashes_sha256"],
    ["index", SyncSnapshot, "uq_sync_snapshots_binding_generation"],
    ["check", SyncBatch, "chk_sync_batch_scope_task"], ["check", SyncBatch, "chk_sync_batch_counters_nonnegative"],
    ["check", SyncBatch, "chk_sync_batch_finished_time"], ["index", SyncBatch, "idx_sync_batches_status_started"],
    ["check", SyncIncident, "chk_sync_incident_seen_order"], ["check", SyncIncident, "chk_sync_incident_recovered_time"],
    ["index", SyncIncident, "uq_sync_incidents_incident_key"], ["index", SyncIncident, "idx_sync_incidents_status_last_seen"],
    ["check", SyncConflictResolution, "chk_sync_conflict_resolution_decision_source"],
    ["index", SyncConflictResolution, "uq_sync_conflict_resolutions_conflict"],
    ["check", TaskSyncBinding, "chk_task_sync_binding_snapshot_generation"],
    ["check", SyncOutbox, "chk_sync_outbox_generation_positive"], ["check", SyncOutbox, "chk_sync_outbox_lease"],
    ["index", NotificationRecord, "uq_notification_records_deduplication_key"],
  ];
  it.each(namedMetadataCases)("registers %s %p.%s", (kind, target, name) => {
    const collection = kind === "check" ? getMetadataArgsStorage().checks : getMetadataArgsStorage().indices;
    expect(collection.some((item) => item.target === target && item.name === name)).toBe(true);
  });

  const upTokens = [
    "sync_batch_source_enum", "sync_batch_scope_enum", "sync_batch_status_enum", "sync_incident_type_enum",
    "sync_incident_severity_enum", "sync_incident_status_enum", "sync_conflict_resolution_decision_enum",
    "sync_conflict_resolution_chosen_source_enum", 'CREATE TABLE "sync_snapshots"', 'CREATE TABLE "sync_batches"',
    'CREATE TABLE "sync_incidents"', 'CREATE TABLE "sync_conflict_resolutions"', "sync_outbox must be empty",
    'ADD "currentSnapshotId" uuid', 'ADD "currentGeneration" integer NOT NULL DEFAULT 0', 'ADD "batchId" uuid',
    'ADD "runId" uuid NOT NULL', 'ADD "generation" integer NOT NULL', 'ADD "desiredPatch" jsonb NOT NULL',
    'ADD "leaseUntil" TIMESTAMP WITH TIME ZONE', 'ADD "claimedBy" character varying(100)',
    "uq_notification_records_deduplication_key", "FK_task_sync_bindings_currentSnapshotId",
    "guard_sync_snapshot_immutable", "guard_sync_conflict_resolution_immutable",
  ] as const;
  it.each(upTokens)("migration up contains %s", async (token) => {
    const runner = new RecordingQueryRunner();
    await new AddTaskSyncReconciliationPersistence1783290000000().up(runner as QueryRunner);
    expect(runner.statements.some((sql) => sql.includes(token))).toBe(true);
  });

  it("migration down restores the Task3 outbox guard before dropping additive columns", async () => {
    const runner = new RecordingQueryRunner();
    await new AddTaskSyncReconciliationPersistence1783290000000().down(runner as QueryRunner);
    const restored = runner.statements.findIndex((sql) => sql.includes("CREATE FUNCTION") && sql.includes("guard_sync_outbox_immutable_columns"));
    const dropped = runner.statements.findIndex((sql) => sql.includes('DROP COLUMN "runId"'));
    expect(restored).toBeGreaterThan(-1);
    expect(dropped).toBeGreaterThan(restored);
    expect(runner.statements[restored]).not.toContain('NEW."runId"');
  });

  it("migration installs both append-only triggers", async () => {
    const runner = new RecordingQueryRunner();
    await new AddTaskSyncReconciliationPersistence1783290000000().up(runner as QueryRunner);
    expect(runner.statements).toEqual(expect.arrayContaining([
      expect.stringContaining('CREATE TRIGGER "trg_sync_snapshot_immutable"'),
      expect.stringContaining('CREATE TRIGGER "trg_sync_conflict_resolution_immutable"'),
    ]));
  });

  it("migration enforces binding snapshot-generation consistency", async () => {
    const runner = new RecordingQueryRunner();
    await new AddTaskSyncReconciliationPersistence1783290000000().up(runner as QueryRunner);
    expect(runner.statements.some((sql) => sql.includes('ADD CONSTRAINT "chk_task_sync_binding_snapshot_generation"'))).toBe(true);
  });

  it.each(["runId", "generation", "desiredPatch", "expectedTargetVersionOrFingerprint"] as const)(
    "migration replacement outbox guard freezes %s",
    async (property) => {
      const runner = new RecordingQueryRunner();
      await new AddTaskSyncReconciliationPersistence1783290000000().up(runner as QueryRunner);
      const guard = runner.statements.find((sql) => sql.includes("CREATE FUNCTION") && sql.includes("guard_sync_outbox_immutable_columns"));
      expect(guard).toContain(`NEW."${property}" IS DISTINCT FROM OLD."${property}"`);
    },
  );

  it.each([
    ['"documentBodySnapshot" text,', true], ['"bodySha256" character varying(64),', true],
    ['"normalizedFields" jsonb NOT NULL', true], ['"summary" character varying(500) NOT NULL', true],
    ['ADD "runId" uuid NOT NULL', true], ['ADD "desiredPatch" jsonb NOT NULL', true],
    ['ADD "providerReceipt" jsonb', true], ['ADD "deduplicationKey" character varying(255)', true],
  ] as const)("migration preserves exact nullability fragment %s", async (fragment) => {
    const runner = new RecordingQueryRunner();
    await new AddTaskSyncReconciliationPersistence1783290000000().up(runner as QueryRunner);
    expect(runner.statements.some((sql) => sql.includes(fragment))).toBe(true);
  });

  it("binds the current snapshot by snapshot id, binding id, and generation", () => {
    const identity = getMetadataArgsStorage().indices.find(
      (item) => item.target === SyncSnapshot && item.name === "uq_sync_snapshots_identity",
    );
    const joinColumns = getMetadataArgsStorage().joinColumns.filter(
      (item) => item.target === TaskSyncBinding && item.propertyName === "currentSnapshot",
    );
    expect(identity?.unique).toBe(true);
    expect(identity?.columns).toEqual(["id", "bindingId", "generation"]);
    expect(joinColumns.map((item) => [item.name, item.referencedColumnName])).toEqual([
      ["currentSnapshotId", "id"], ["id", "bindingId"], ["currentGeneration", "generation"],
    ]);
  });

  it("migration installs the composite current-snapshot foreign key", async () => {
    const runner = new RecordingQueryRunner();
    await new AddTaskSyncReconciliationPersistence1783290000000().up(runner as QueryRunner);
    expect(runner.statements).toEqual(expect.arrayContaining([
      expect.stringContaining('UNIQUE INDEX "uq_sync_snapshots_identity"'),
      expect.stringContaining('FOREIGN KEY ("currentSnapshotId", "id", "currentGeneration") REFERENCES "sync_snapshots"("id", "bindingId", "generation")'),
    ]));
  });

  it("restricts provider receipts to typed resourceId and revision keys", () => {
    const check = getMetadataArgsStorage().checks.find(
      (item) => item.target === SyncOutbox && item.name === "chk_sync_outbox_provider_receipt_safe",
    );
    expect(check?.expression).toContain(`("providerReceipt" - 'resourceId' - 'revision') = '{}'::jsonb`);
    expect(check?.expression).toContain(`jsonb_typeof("providerReceipt"->'resourceId') = 'string'::text`);
    expect(check?.expression).toContain(`jsonb_typeof("providerReceipt"->'revision') = 'number'::text`);
    expect(check?.expression).toContain(`~ '^(0|[1-9][0-9]*)$'`);
  });

  it("locks outbox before asserting emptiness and adding required columns", async () => {
    const runner = new RecordingQueryRunner();
    await new AddTaskSyncReconciliationPersistence1783290000000().up(runner as QueryRunner);
    const lock = runner.statements.findIndex((sql) => sql === 'LOCK TABLE "sync_outbox" IN ACCESS EXCLUSIVE MODE');
    const assertion = runner.statements.findIndex((sql) => sql.includes("sync_outbox must be empty"));
    const requiredColumn = runner.statements.findIndex((sql) => sql.includes('ADD "runId" uuid NOT NULL'));
    expect(lock).toBeGreaterThan(-1);
    expect(assertion).toBeGreaterThan(lock);
    expect(requiredColumn).toBeGreaterThan(assertion);
  });
});
