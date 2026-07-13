import "reflect-metadata";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { getMetadataArgsStorage } from "typeorm";
import type { QueryRunner } from "typeorm";
import { SyncSnapshot } from "./entities/sync-snapshot.entity";
import { SyncBatch } from "./entities/sync-batch.entity";
import { SyncIncident } from "./entities/sync-incident.entity";
import { SyncConflictResolution } from "./entities/sync-conflict-resolution.entity";
import { AddTaskSyncReconciliationPersistence1783290000000 } from "../../migrations/1783290000000-add-task-sync-reconciliation-persistence";
import { UpgradeTaskSyncSnapshotIdentity1783320000000 } from "../../migrations/1783320000000-upgrade-task-sync-snapshot-identity";
import { AddTaskSyncIncidentNotificationRule1783330000000 } from "../../migrations/1783330000000-add-task-sync-incident-notification-rule";
import { TaskSyncBinding } from "./entities/task-sync-binding.entity";
import { SyncRun } from "./entities/sync-run.entity";
import { SyncOutbox } from "./entities/sync-outbox.entity";
import {
  NOTIFICATION_DELIVERY_MODES,
  NOTIFICATION_RECORD_STATUSES,
  NotificationRecord,
} from "../notification/entities/notification-record.entity";
import {
  NOTIFICATION_TRIGGER_EVENTS,
  NotificationRule,
} from "../notification/entities/notification-rule.entity";
import { transitionNotificationRecordStatus } from "../notification/notification-record-status.state-machine";

type EntityClass = new () => object;
class RecordingQueryRunner {
  readonly statements: string[] = [];
  async query(sql: string): Promise<unknown[]> { this.statements.push(sql); return []; }
}

interface MigrationContract {
  up(queryRunner: QueryRunner): Promise<void>;
  down(queryRunner: QueryRunner): Promise<void>;
}

type MigrationContractConstructor = new () => MigrationContract;

function loadOutboxWorkerMigration(): MigrationContractConstructor {
  const migrationPath = resolve(
    __dirname,
    "../../migrations/1783310000000-harden-sync-outbox-worker.ts",
  );
  expect(existsSync(migrationPath)).toBe(true);
  const loaded: unknown = jest.requireActual(
    "../../migrations/1783310000000-harden-sync-outbox-worker",
  );
  if (
    typeof loaded !== "object" ||
    loaded === null ||
    !("HardenSyncOutboxWorker1783310000000" in loaded) ||
    typeof loaded.HardenSyncOutboxWorker1783310000000 !== "function"
  ) {
    throw new Error("Task 4D outbox worker migration must export its named class");
  }
  return loaded.HardenSyncOutboxWorker1783310000000 as MigrationContractConstructor;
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
    [SyncOutbox, "lastErrorKind", "varchar", true], [SyncOutbox, "lastErrorRetriable", "boolean", true],
    [NotificationRecord, "deduplicationKey", "varchar", true],
    [NotificationRecord, "deliveryMode", "enum", false],
    [NotificationRecord, "providerIdempotencyKey", "varchar", true],
    [NotificationRecord, "deliveryAttempts", "int", false],
    [NotificationRecord, "firstClaimedAt", "timestamptz", true],
    [NotificationRecord, "nextAttemptAt", "timestamptz", true],
    [NotificationRecord, "leaseUntil", "timestamptz", true],
    [NotificationRecord, "claimedBy", "uuid", true],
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
    ["check", SyncOutbox, "chk_sync_outbox_attempts_lifecycle"],
    ["check", SyncOutbox, "chk_sync_outbox_error_facts"],
    ["index", SyncOutbox, "idx_sync_outbox_status_lease"],
    ["index", NotificationRecord, "uq_notification_records_deduplication_key"],
    ["index", NotificationRecord, "uq_notification_records_provider_idempotency_key"],
    ["index", NotificationRecord, "idx_notification_records_required_recovery"],
    ["check", NotificationRecord, "chk_notification_records_delivery_mode"],
    ["check", NotificationRecord, "chk_notification_records_delivery_attempts"],
    ["check", NotificationRecord, "chk_notification_records_delivery_claim"],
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

  it("the applied reconciliation migration retains its legacy snapshot and receipt contracts", async () => {
    const runner = new RecordingQueryRunner();
    await new AddTaskSyncReconciliationPersistence1783290000000().up(runner as QueryRunner);
    expect(runner.statements).toEqual(expect.arrayContaining([
      expect.stringContaining('FOREIGN KEY ("currentSnapshotId") REFERENCES "sync_snapshots"("id")'),
      expect.stringContaining(`NOT ("providerReceipt" ?| ARRAY['body','secret'])`),
    ]));
    expect(runner.statements).not.toEqual(expect.arrayContaining([
      expect.stringContaining('UNIQUE INDEX "uq_sync_snapshots_identity"'),
      expect.stringContaining('FOREIGN KEY ("currentSnapshotId", "id", "currentGeneration")'),
      expect.stringContaining(`("providerReceipt" - 'resourceId' - 'revision') = '{}'::jsonb`),
    ]));
  });

  it("the follow-up migration owns the composite snapshot and strict receipt upgrade", async () => {
    const runner = new RecordingQueryRunner();
    await new UpgradeTaskSyncSnapshotIdentity1783320000000().up(runner as QueryRunner);
    expect(runner.statements).toEqual(expect.arrayContaining([
      expect.stringContaining('UNIQUE INDEX "uq_sync_snapshots_identity"'),
      expect.stringContaining('FOREIGN KEY ("currentSnapshotId", "id", "currentGeneration") REFERENCES "sync_snapshots"("id", "bindingId", "generation")'),
      expect.stringContaining(`("providerReceipt" - 'resourceId' - 'revision') = '{}'::jsonb`),
    ]));
  });

  it("the incident-notification migration owns its additive schema without unsafe enum extension", async () => {
    const runner = new RecordingQueryRunner();
    await new AddTaskSyncIncidentNotificationRule1783330000000().up(
      runner as QueryRunner,
    );
    expect(runner.statements).toEqual(
      expect.arrayContaining([
        expect.stringContaining("notification_trigger_event_enum_178333_new"),
        expect.stringContaining("notification_record_status_enum_178333_new"),
        expect.stringContaining('ADD "deliveryMode"'),
        expect.stringContaining(
          'ADD CONSTRAINT "chk_notification_records_delivery_mode"',
        ),
        expect.stringContaining(
          'CREATE INDEX "idx_notification_records_required_recovery"',
        ),
        expect.stringContaining("'task_sync_incident'"),
      ]),
    );
    expect(
      runner.statements.some((sql) => /ALTER TYPE .* ADD VALUE/iu.test(sql)),
    ).toBe(false);
  });

  it("maps the incident trigger, required delivery modes, and processing state exactly", () => {
    expect(NOTIFICATION_TRIGGER_EVENTS).toContain("task_sync_incident");
    expect(NOTIFICATION_DELIVERY_MODES).toEqual(["fallback", "all_required"]);
    expect(NOTIFICATION_RECORD_STATUSES).toEqual([
      "pending",
      "sent",
      "delivered",
      "failed",
      "escalated_to_email",
      "processing",
    ]);
    expect(
      metadataColumn(NotificationRule, "triggerEvent").options.enum,
    ).toContain("task_sync_incident");
  });

  it("allows required delivery claim, recovery, and settlement transitions", () => {
    expect(transitionNotificationRecordStatus("pending", "processing")).toBe(
      "processing",
    );
    expect(transitionNotificationRecordStatus("processing", "pending")).toBe(
      "pending",
    );
    expect(transitionNotificationRecordStatus("processing", "sent")).toBe("sent");
    expect(transitionNotificationRecordStatus("processing", "failed")).toBe(
      "failed",
    );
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

  describe("Task 4D outbox worker migration", () => {
    let up: readonly string[];
    let down: readonly string[];

    beforeAll(async () => {
      const Migration = loadOutboxWorkerMigration();
      const upRunner = new RecordingQueryRunner();
      const downRunner = new RecordingQueryRunner();
      await new Migration().up(upRunner as QueryRunner);
      await new Migration().down(downRunner as QueryRunner);
      up = upRunner.statements;
      down = downRunner.statements;
    });

    it("fails closed under an exclusive lock before adding typed error facts", () => {
      const lock = up.findIndex(
        (sql) => sql === 'LOCK TABLE "sync_outbox" IN ACCESS EXCLUSIVE MODE',
      );
      const historicalGuard = up.findIndex(
        (sql) =>
          sql.includes("historical retry_wait or failed rows") &&
          sql.includes("lastErrorSummary"),
      );
      const firstErrorColumn = up.findIndex((sql) =>
        sql.includes('ADD "lastErrorKind" character varying(64)'),
      );
      const errorCheck = up.findIndex((sql) =>
        sql.includes('ADD CONSTRAINT "chk_sync_outbox_error_facts"'),
      );
      expect(lock).toBeGreaterThanOrEqual(0);
      expect(historicalGuard).toBeGreaterThan(lock);
      expect(firstErrorColumn).toBeGreaterThan(historicalGuard);
      expect(errorCheck).toBeGreaterThan(firstErrorColumn);
    });

    it("replaces the weak attempt check with the closed four-attempt lifecycle", () => {
      expect(up).toEqual(
        expect.arrayContaining([
          expect.stringContaining(
            'DROP CONSTRAINT "chk_sync_outbox_attempts_nonnegative"',
          ),
          expect.stringContaining(
            'ADD CONSTRAINT "chk_sync_outbox_attempts_lifecycle"',
          ),
        ]),
      );
      const lifecycle = up.find((sql) =>
        sql.includes('ADD CONSTRAINT "chk_sync_outbox_attempts_lifecycle"'),
      );
      expect(lifecycle).toContain(`"status" = 'pending' AND "attempts" = 0`);
      expect(lifecycle).toContain(`"status" = 'retry_wait' AND "attempts" BETWEEN 1 AND 3`);
      expect(lifecycle).toContain(`"status" IN ('processing', 'succeeded', 'failed') AND "attempts" BETWEEN 1 AND 4`);
      expect(lifecycle).toContain(`"status" = 'archived' AND "attempts" BETWEEN 0 AND 4`);
      expect(lifecycle).not.toContain('"attempts" >= 5');
    });

    it("requires the complete safe error triple only in failed delivery states", () => {
      const errorFacts = up.find((sql) =>
        sql.includes('ADD CONSTRAINT "chk_sync_outbox_error_facts"'),
      );
      expect(errorFacts).toContain(`"status" IN ('retry_wait', 'failed')`);
      expect(errorFacts).toContain('"lastErrorSummary" IS NOT NULL');
      expect(errorFacts).toContain('"lastErrorKind" IS NOT NULL');
      expect(errorFacts).toContain('"lastErrorRetriable" IS NOT NULL');
      expect(errorFacts).toContain(`"status" NOT IN ('retry_wait', 'failed')`);
      expect(errorFacts).toContain('"lastErrorSummary" IS NULL');
      expect(errorFacts).toContain('"lastErrorKind" IS NULL');
      expect(errorFacts).toContain('"lastErrorRetriable" IS NULL');
    });

    it("binds each outbox row to a run from the same binding and indexes lease recovery", () => {
      expect(up).toEqual(
        expect.arrayContaining([
          expect.stringContaining('DROP CONSTRAINT "FK_sync_outbox_runId"'),
          expect.stringContaining(
            'ADD CONSTRAINT "FK_sync_outbox_run_binding" FOREIGN KEY ("runId", "bindingId") REFERENCES "sync_runs"("id", "bindingId")',
          ),
          expect.stringContaining(
            'CREATE INDEX "idx_sync_outbox_status_lease" ON "sync_outbox" ("status", "leaseUntil")',
          ),
        ]),
      );
    });

    it("does not replace or mutate the immutable-operation trigger", () => {
      expect(
        up.some(
          (sql) =>
            sql.includes("guard_sync_outbox_immutable_columns") ||
            sql.includes("trg_sync_outbox_immutable_columns"),
        ),
      ).toBe(false);
    });

    it("reverts dependencies before columns and restores the prior contracts", () => {
      const compositeFk = down.findIndex((sql) =>
        sql.includes('DROP CONSTRAINT "FK_sync_outbox_run_binding"'),
      );
      const leaseIndex = down.findIndex((sql) =>
        sql.includes('DROP INDEX "public"."idx_sync_outbox_status_lease"'),
      );
      const errorCheck = down.findIndex((sql) =>
        sql.includes('DROP CONSTRAINT "chk_sync_outbox_error_facts"'),
      );
      const attemptCheck = down.findIndex((sql) =>
        sql.includes('DROP CONSTRAINT "chk_sync_outbox_attempts_lifecycle"'),
      );
      const errorColumn = down.findIndex((sql) =>
        sql.includes('DROP COLUMN "lastErrorRetriable"'),
      );
      const oldAttemptCheck = down.findIndex((sql) =>
        sql.includes('ADD CONSTRAINT "chk_sync_outbox_attempts_nonnegative"'),
      );
      const oldRunFk = down.findIndex((sql) =>
        sql.includes('ADD CONSTRAINT "FK_sync_outbox_runId"'),
      );
      expect(compositeFk).toBeGreaterThanOrEqual(0);
      expect(leaseIndex).toBeGreaterThan(compositeFk);
      expect(errorCheck).toBeGreaterThan(leaseIndex);
      expect(attemptCheck).toBeGreaterThan(errorCheck);
      expect(errorColumn).toBeGreaterThan(attemptCheck);
      expect(oldAttemptCheck).toBeGreaterThan(errorColumn);
      expect(oldRunFk).toBeGreaterThan(oldAttemptCheck);
    });
  });
});
