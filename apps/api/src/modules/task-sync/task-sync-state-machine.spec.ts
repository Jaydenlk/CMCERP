import "reflect-metadata";
import { getMetadataArgsStorage } from "typeorm";
import {
  IllegalTaskSyncStatusTransitionError,
  transitionTaskSyncStatus,
} from "./task-sync-state-machine";
import {
  TASK_SYNC_STATUSES,
  TaskSyncBinding,
  TaskSyncStatus,
} from "./entities/task-sync-binding.entity";
import { SyncOutbox } from "./entities/sync-outbox.entity";
import { SyncRun } from "./entities/sync-run.entity";
import { SyncConflict } from "./entities/sync-conflict.entity";
import { TaskSyncModule } from "./task-sync.module";
import { ALL_ENTITIES } from "../../entities";
import { AppModule } from "../../app.module";

type EntityClass = new () => object;

function column(entity: EntityClass, propertyName: string) {
  const metadata = getMetadataArgsStorage().columns.find(
    (candidate) => candidate.target === entity && candidate.propertyName === propertyName,
  );
  expect(metadata).toBeDefined();
  return metadata!;
}

function relation(entity: EntityClass, propertyName: string) {
  const metadata = getMetadataArgsStorage().relations.find(
    (candidate) => candidate.target === entity && candidate.propertyName === propertyName,
  );
  expect(metadata).toBeDefined();
  return metadata!;
}

function index(entity: EntityClass, name: string) {
  const metadata = getMetadataArgsStorage().indices.find(
    (candidate) => candidate.target === entity && candidate.name === name,
  );
  expect(metadata).toBeDefined();
  return metadata!;
}

describe("TaskSync durable domain", () => {
  describe("status state machine", () => {
    const legalCases: Array<[TaskSyncStatus, TaskSyncStatus]> = [
      ["pending", "processing"],
      ["processing", "succeeded"],
      ["processing", "retry_wait"],
      ["processing", "failed"],
      ["processing", "conflicted"],
      ["processing", "archived"],
      ["retry_wait", "processing"],
    ];

    it.each(legalCases)("allows %s -> %s", (from, to) => {
      expect(transitionTaskSyncStatus(from, to)).toBe(to);
    });

    const illegalCases: Array<[TaskSyncStatus, TaskSyncStatus]> = [
      ["pending", "succeeded"],
      ["pending", "retry_wait"],
      ["retry_wait", "succeeded"],
      ["succeeded", "processing"],
      ["failed", "processing"],
      ["conflicted", "processing"],
      ["archived", "processing"],
    ];

    it.each(illegalCases)("fails closed for %s -> %s", (from, to) => {
      expect(() => transitionTaskSyncStatus(from, to)).toThrow(
        IllegalTaskSyncStatusTransitionError,
      );
    });

    it("exposes the exact persisted status enum", () => {
      expect(TASK_SYNC_STATUSES).toEqual([
        "pending",
        "processing",
        "succeeded",
        "retry_wait",
        "failed",
        "conflicted",
        "archived",
      ]);
    });
  });

  describe("TypeORM metadata", () => {
    it("registers every sync entity in the shared entity source", () => {
      expect(ALL_ENTITIES).toEqual(
        expect.arrayContaining([TaskSyncBinding, SyncOutbox, SyncRun, SyncConflict]),
      );
    });

    it("registers TaskSyncModule in the persistent application graph", () => {
      const imports = Reflect.getMetadata("imports", AppModule) as readonly unknown[];
      expect(imports).toContain(TaskSyncModule);
    });

    it("maps the four durable tables", () => {
      const tables = getMetadataArgsStorage().tables;
      expect(tables.find((item) => item.target === TaskSyncBinding)?.name).toBe(
        "task_sync_bindings",
      );
      expect(tables.find((item) => item.target === SyncOutbox)?.name).toBe("sync_outbox");
      expect(tables.find((item) => item.target === SyncRun)?.name).toBe("sync_runs");
      expect(tables.find((item) => item.target === SyncConflict)?.name).toBe(
        "sync_conflicts",
      );
    });

    it("binds one durable row to each task through a restrictive FK", () => {
      expect(column(TaskSyncBinding, "taskId").options.type).toBe("uuid");
      expect(index(TaskSyncBinding, "uq_task_sync_bindings_task").unique).toBe(true);
      expect(relation(TaskSyncBinding, "task").options.onDelete).toBe("RESTRICT");
    });

    it("stores document, wiki, and Bitable identifiers plus independent versions", () => {
      for (const name of [
        "documentId",
        "wikiNodeToken",
        "bitableAppToken",
        "bitableTableId",
        "bitableRecordId",
      ]) {
        expect(column(TaskSyncBinding, name).options.type).toBe("varchar");
      }
      for (const name of ["erpVersion", "documentVersion", "bitableVersion"]) {
        expect(column(TaskSyncBinding, name).options.type).toBe("int");
      }
      expect(column(TaskSyncBinding, "lastSuccessfulSyncAt").options.type).toBe(
        "timestamptz",
      );
    });

    it("archives bindings with status and timestamp rather than delete metadata", () => {
      const status = column(TaskSyncBinding, "status");
      expect(status.options.enumName).toBe("task_sync_status_enum");
      expect(status.options.enum).toEqual(TASK_SYNC_STATUSES);
      expect(column(TaskSyncBinding, "archivedAt").options.type).toBe("timestamptz");
      const deleteDateColumns = getMetadataArgsStorage().columns.filter(
        (candidate) =>
          candidate.target === TaskSyncBinding && candidate.mode === "deleteDate",
      );
      expect(deleteDateColumns).toHaveLength(0);
    });

    it("keeps typed immutable outbox payload metadata and unique idempotency", () => {
      expect(column(SyncOutbox, "payload").options.type).toBe("jsonb");
      expect(column(SyncOutbox, "operation").options.enumName).toBe(
        "sync_outbox_operation_enum",
      );
      expect(index(SyncOutbox, "uq_sync_outbox_idempotency_key").unique).toBe(true);
      expect(column(SyncOutbox, "attempts").options.type).toBe("int");
      expect(column(SyncOutbox, "nextAttemptAt").options.type).toBe("timestamptz");
      expect(column(SyncOutbox, "createdAt").mode).toBe("createDate");
    });

    it("records run scope, source, counters, timing, and safe error summary", () => {
      expect(column(SyncRun, "scope").options.enumName).toBe("sync_run_scope_enum");
      expect(column(SyncRun, "source").options.enumName).toBe("sync_run_source_enum");
      for (const name of [
        "attemptedCount",
        "succeededCount",
        "failedCount",
        "conflictCount",
      ]) {
        expect(column(SyncRun, name).options.type).toBe("int");
      }
      expect(column(SyncRun, "startedAt").options.type).toBe("timestamptz");
      expect(column(SyncRun, "finishedAt").options.type).toBe("timestamptz");
      expect(column(SyncRun, "errorSummary").options.type).toBe("varchar");
    });

    it("freezes all three conflict values and their matching versions", () => {
      for (const name of ["erpValue", "documentValue", "bitableValue"]) {
        expect(column(SyncConflict, name).options.type).toBe("jsonb");
      }
      for (const name of ["erpVersion", "documentVersion", "bitableVersion"]) {
        expect(column(SyncConflict, name).options.type).toBe("int");
      }
      expect(column(SyncConflict, "fieldName").options.type).toBe("varchar");
      expect(column(SyncConflict, "detectedAt").options.type).toBe("timestamptz");
    });

    it("links conflicts to binding, task, and run and deduplicates one incident", () => {
      expect(relation(SyncConflict, "binding").options.onDelete).toBe("RESTRICT");
      expect(relation(SyncConflict, "task").options.onDelete).toBe("RESTRICT");
      expect(relation(SyncConflict, "run").options.onDelete).toBe("RESTRICT");
      const dedup = index(SyncConflict, "uq_sync_conflicts_incident");
      expect(dedup.unique).toBe(true);
      expect(dedup.columns).toEqual([
        "bindingId",
        "fieldName",
        "erpVersion",
        "documentVersion",
        "bitableVersion",
      ]);
    });
  });
});
