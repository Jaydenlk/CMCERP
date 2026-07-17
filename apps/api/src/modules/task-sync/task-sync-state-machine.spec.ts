import "reflect-metadata";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getMetadataArgsStorage } from "typeorm";
import type { QueryRunner } from "typeorm";
import {
  IllegalTaskSyncStatusTransitionError,
  resolveTaskSyncBindingConflict,
  transitionSyncOutboxStatus,
  transitionSyncRunStatus,
  transitionTaskSyncBindingStatus,
} from "./task-sync-state-machine";
import {
  TASK_SYNC_BINDING_STATUSES,
  TaskSyncBinding,
} from "./entities/task-sync-binding.entity";
import type { TaskSyncBindingStatus } from "./entities/task-sync-binding.entity";
import {
  SYNC_OUTBOX_OPERATIONS,
  SYNC_OUTBOX_STATUSES,
  SYNC_TARGETS,
  SyncOutbox,
} from "./entities/sync-outbox.entity";
import type {
  SyncOperationPayload,
  SyncOutboxStatus,
} from "./entities/sync-outbox.entity";
import { SYNC_RUN_STATUSES, SyncRun } from "./entities/sync-run.entity";
import type { SyncRunStatus } from "./entities/sync-run.entity";
import { SyncConflict } from "./entities/sync-conflict.entity";
import { TaskSyncModule } from "./task-sync.module";
import { ALL_ENTITIES } from "../../entities";
import { CreateTaskSync1783280000000 } from "../../migrations/1783280000000-create-task-sync";
import { collectTaskSyncSchemaQueries } from "../../../scripts/verify-task-sync-schema";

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

function check(entity: EntityClass, name: string) {
  const metadata = getMetadataArgsStorage().checks.find(
    (candidate) => candidate.target === entity && candidate.name === name,
  );
  expect(metadata).toBeDefined();
  return metadata!;
}

class RecordingQueryRunner {
  readonly statements: string[] = [];

  async query(statement: string): Promise<unknown[]> {
    this.statements.push(statement);
    return [];
  }
}

function restoreEnvironmentVariable(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

function transitionCases<T extends string>(
  statuses: readonly T[],
  legal: readonly (readonly [T, T])[],
): { legal: Array<[T, T]>; illegal: Array<[T, T]> } {
  const legalKeys = new Set(legal.map(([from, to]) => `${from}->${to}`));
  const all = statuses.flatMap((from) => statuses.map((to): [T, T] => [from, to]));
  return {
    legal: all.filter(([from, to]) => legalKeys.has(`${from}->${to}`)),
    illegal: all.filter(([from, to]) => !legalKeys.has(`${from}->${to}`)),
  };
}

describe("TaskSync durable domain", () => {
  describe("schema parity query classification", () => {
    it("captures every TaskSync table, enum, constraint, trigger, and function query", () => {
      const queries = [
        'ALTER TABLE "sync_outbox" ALTER COLUMN "nextAttemptAt" TYPE text',
        'DROP TYPE "public"."sync_run_status_enum"',
        'ALTER TABLE "other_table" DROP CONSTRAINT "chk_sync_run_result_counts"',
        'DROP TRIGGER "trg_sync_conflict_immutable_columns" ON "other_table"',
        'DROP FUNCTION "public"."guard_sync_outbox_immutable_columns"()',
        'ALTER TABLE "members" ALTER COLUMN "name" TYPE text',
      ];
      expect(collectTaskSyncSchemaQueries(queries)).toEqual(queries.slice(0, 5));
    });
  });

  describe("separate lifecycle state machines", () => {
    const bindingCases = transitionCases<TaskSyncBindingStatus>(
      TASK_SYNC_BINDING_STATUSES,
      [
        ["active", "conflicted"],
        ["active", "archived"],
        ["conflicted", "archived"],
      ],
    );

    it.each(bindingCases.legal)("binding allows %s -> %s", (from, to) => {
      expect(transitionTaskSyncBindingStatus(from, to)).toBe(to);
    });

    it.each(bindingCases.illegal)("binding rejects %s -> %s", (from, to) => {
      expect(() => transitionTaskSyncBindingStatus(from, to)).toThrow(
        IllegalTaskSyncStatusTransitionError,
      );
    });

    it.each<TaskSyncBindingStatus>(["active", "archived"])(
      "conflict resolution rejects non-conflicted binding status %s",
      (status) => {
        expect(() => resolveTaskSyncBindingConflict(status)).toThrow(
          IllegalTaskSyncStatusTransitionError,
        );
      },
    );

    it("conflict resolution explicitly returns a binding to active", () => {
      expect(resolveTaskSyncBindingConflict("conflicted")).toBe("active");
    });

    const runCases = transitionCases<SyncRunStatus>(SYNC_RUN_STATUSES, [
      ["pending", "processing"],
      ["processing", "succeeded"],
      ["processing", "failed"],
      ["processing", "conflicted"],
    ]);

    it.each(runCases.legal)("run allows %s -> %s", (from, to) => {
      expect(transitionSyncRunStatus(from, to)).toBe(to);
    });

    it.each(runCases.illegal)("run rejects %s -> %s", (from, to) => {
      expect(() => transitionSyncRunStatus(from, to)).toThrow(
        IllegalTaskSyncStatusTransitionError,
      );
    });

    const outboxCases = transitionCases<SyncOutboxStatus>(SYNC_OUTBOX_STATUSES, [
      ["pending", "processing"],
      ["pending", "archived"],
      ["processing", "succeeded"],
      ["processing", "retry_wait"],
      ["processing", "failed"],
      ["processing", "archived"],
      ["retry_wait", "processing"],
      ["retry_wait", "archived"],
    ]);

    it.each(outboxCases.legal)("outbox allows %s -> %s", (from, to) => {
      expect(transitionSyncOutboxStatus(from, to)).toBe(to);
    });

    it.each(outboxCases.illegal)("outbox rejects %s -> %s", (from, to) => {
      expect(() => transitionSyncOutboxStatus(from, to)).toThrow(
        IllegalTaskSyncStatusTransitionError,
      );
    });
  });

  describe("TypeORM metadata", () => {
    it("registers every sync entity in the shared entity source", () => {
      expect(ALL_ENTITIES).toEqual(
        expect.arrayContaining([TaskSyncBinding, SyncOutbox, SyncRun, SyncConflict]),
      );
    });

    it("registers TaskSyncModule without relying on ambient persistence environment", () => {
      const ambientDatabaseUrl = process.env.DATABASE_URL;
      const ambientRedisUrl = process.env.REDIS_URL;
      try {
        delete process.env.DATABASE_URL;
        delete process.env.REDIS_URL;
        const databaseUrl = process.env.DATABASE_URL;
        const redisUrl = process.env.REDIS_URL;
        const warning = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        jest.resetModules();
        try {
          jest.isolateModules(() => {
            const appModule = jest.requireActual<typeof import("../../app.module")>(
              "../../app.module",
            );
            expect(
              appModule.PERSISTENT_DOMAIN_MODULES.some(
                (domainModule) => domainModule.name === TaskSyncModule.name,
              ),
            ).toBe(true);
          });
        } finally {
          warning.mockRestore();
          restoreEnvironmentVariable("DATABASE_URL", databaseUrl);
          restoreEnvironmentVariable("REDIS_URL", redisUrl);
        }
        expect(process.env.DATABASE_URL).toBeUndefined();
        expect(process.env.REDIS_URL).toBeUndefined();
      } finally {
        restoreEnvironmentVariable("DATABASE_URL", ambientDatabaseUrl);
        restoreEnvironmentVariable("REDIS_URL", ambientRedisUrl);
      }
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

    it.each([SyncOutbox, SyncRun, SyncConflict])(
      "%p derives its task through binding instead of storing an independent taskId",
      (entity) => {
        const columns = getMetadataArgsStorage().columns.filter(
          (candidate) => candidate.target === entity,
        );
        const relations = getMetadataArgsStorage().relations.filter(
          (candidate) => candidate.target === entity,
        );
        expect(columns.find((candidate) => candidate.propertyName === "taskId")).toBeUndefined();
        expect(relations.find((candidate) => candidate.propertyName === "task")).toBeUndefined();
      },
    );

    it("makes a run addressable by the composite (id, bindingId) key", () => {
      const composite = index(SyncRun, "uq_sync_runs_id_binding");
      expect(composite.unique).toBe(true);
      expect(composite.columns).toEqual(["id", "bindingId"]);
    });

    it("joins a conflict run through both runId and bindingId", () => {
      const joins = getMetadataArgsStorage().joinColumns.filter(
        (candidate) => candidate.target === SyncConflict && candidate.propertyName === "run",
      );
      expect(
        joins.map((candidate) => ({
          name: candidate.name,
          referencedColumnName: candidate.referencedColumnName,
        })),
      ).toEqual([
        { name: "runId", referencedColumnName: "id" },
        { name: "bindingId", referencedColumnName: "bindingId" },
      ]);
    });

    it("joins an outbox run through its full reconciliation identity", () => {
      const joins = getMetadataArgsStorage().joinColumns.filter(
        (candidate) => candidate.target === SyncOutbox && candidate.propertyName === "run",
      );
      expect(
        joins.map((candidate) => ({
          name: candidate.name,
          referencedColumnName: candidate.referencedColumnName,
        })),
      ).toEqual([
        { name: "runId", referencedColumnName: "id" },
        { name: "bindingId", referencedColumnName: "bindingId" },
        { name: "generation", referencedColumnName: "candidateGeneration" },
      ]);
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
      expect(status.options.enumName).toBe("task_sync_binding_status_enum");
      expect(status.options.enum).toEqual(TASK_SYNC_BINDING_STATUSES);
      expect(column(TaskSyncBinding, "archivedAt").options.type).toBe("timestamptz");
      const deleteDateColumns = getMetadataArgsStorage().columns.filter(
        (candidate) =>
          candidate.target === TaskSyncBinding && candidate.mode === "deleteDate",
      );
      expect(deleteDateColumns).toHaveLength(0);
    });

    it("keeps typed immutable outbox payload metadata and unique idempotency", () => {
      expect(column(SyncOutbox, "payload").options.type).toBe("jsonb");
      expect(column(SyncOutbox, "operation").options.enum).toEqual(
        SYNC_OUTBOX_OPERATIONS,
      );
      expect(index(SyncOutbox, "uq_sync_outbox_idempotency_key").unique).toBe(true);
      expect(column(SyncOutbox, "attempts").options.type).toBe("int");
      expect(column(SyncOutbox, "nextAttemptAt").options.type).toBe("timestamptz");
      expect(column(SyncOutbox, "createdAt").mode).toBe("createDate");
    });

    it("models outbox payload as operation-discriminated document or Bitable work", () => {
      const upsert: SyncOperationPayload = {
        operation: "upsert",
        target: "document",
        changedFields: ["title"],
      };
      const archive: SyncOperationPayload = {
        operation: "archive",
        target: "bitable",
      };
      expect(SYNC_TARGETS).toEqual(["document", "bitable"]);
      expect(upsert.operation).toBe("upsert");
      expect(archive.operation).toBe("archive");
    });

    it("uses independent persisted status enums for binding, outbox, and run", () => {
      expect(column(TaskSyncBinding, "status").options.enumName).toBe(
        "task_sync_binding_status_enum",
      );
      expect(column(SyncOutbox, "status").options.enum).toEqual(SYNC_OUTBOX_STATUSES);
      expect(column(SyncRun, "status").options.enumName).toBe("sync_run_status_enum");
    });

    it("declares lifecycle-bounded attempts and lifecycle time checks in entity metadata", () => {
      expect(check(TaskSyncBinding, "chk_task_sync_binding_versions_nonnegative")).toBeDefined();
      expect(check(TaskSyncBinding, "chk_task_sync_binding_archive_time")).toBeDefined();
      expect(check(SyncOutbox, "chk_sync_outbox_attempts_lifecycle").expression).toContain(
        `"status" = 'retry_wait' AND "attempts" BETWEEN 1 AND 3`,
      );
      expect(check(SyncOutbox, "chk_sync_outbox_attempts_lifecycle").expression).toContain(
        `"status" IN ('processing', 'succeeded', 'failed') AND "attempts" BETWEEN 1 AND 4`,
      );
      expect(
        getMetadataArgsStorage().checks.some(
          (candidate) =>
            candidate.target === SyncOutbox &&
            candidate.name === "chk_sync_outbox_attempts_nonnegative",
        ),
      ).toBe(false);
      expect(check(SyncOutbox, "chk_sync_outbox_payload_shape")).toBeDefined();
      expect(check(SyncOutbox, "chk_sync_outbox_retry_time")).toBeDefined();
      expect(check(SyncOutbox, "chk_sync_outbox_processed_time")).toBeDefined();
      expect(check(SyncOutbox, "chk_sync_outbox_error_facts")).toBeDefined();
      expect(index(SyncOutbox, "idx_sync_outbox_status_lease").columns).toEqual([
        "status",
        "leaseUntil",
      ]);
      expect(check(SyncRun, "chk_sync_run_counters_nonnegative")).toBeDefined();
      expect(check(SyncRun, "chk_sync_run_result_counts")).toBeDefined();
      expect(check(SyncRun, "chk_sync_run_finished_time")).toBeDefined();
      expect(check(SyncConflict, "chk_sync_conflict_versions_nonnegative")).toBeDefined();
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

    it("links conflicts to binding and run and deduplicates one incident", () => {
      expect(relation(SyncConflict, "binding").options.onDelete).toBe("RESTRICT");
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

  describe("migration contract", () => {
    let up: readonly string[];
    let down: readonly string[];

    beforeAll(async () => {
      const migration = new CreateTaskSync1783280000000();
      const upRunner = new RecordingQueryRunner();
      const downRunner = new RecordingQueryRunner();
      await migration.up(upRunner as QueryRunner);
      await migration.down(downRunner as QueryRunner);
      up = upRunner.statements;
      down = downRunner.statements;
    });

    function tableStatement(tableName: string): string {
      const statement = up.find((sql) => sql.startsWith(`CREATE TABLE "${tableName}"`));
      expect(statement).toBeDefined();
      return statement!;
    }

    it("creates each independent status enum exactly once", () => {
      for (const name of [
        "task_sync_binding_status_enum",
        "sync_outbox_status_enum",
        "sync_run_status_enum",
      ]) {
        expect(up.filter((sql) => sql.includes(`CREATE TYPE "public"."${name}"`))).toHaveLength(
          1,
        );
      }
      expect(up.some((sql) => sql.includes('CREATE TYPE "public"."task_sync_status_enum"'))).toBe(
        false,
      );
    });

    it("creates the run composite key and conflict composite foreign key", () => {
      expect(
        up.some((sql) =>
          sql.includes(
            'CREATE UNIQUE INDEX "uq_sync_runs_id_binding" ON "sync_runs" ("id", "bindingId")',
          ),
        ),
      ).toBe(true);
      expect(
        up.some((sql) =>
          sql.includes(
            'FOREIGN KEY ("runId", "bindingId") REFERENCES "sync_runs"("id", "bindingId")',
          ),
        ),
      ).toBe(true);
    });

    it("enforces non-negative values, time consistency, and payload-operation agreement", () => {
      for (const name of [
        "chk_task_sync_binding_versions_nonnegative",
        "chk_task_sync_binding_archive_time",
        "chk_sync_outbox_attempts_nonnegative",
        "chk_sync_outbox_payload_shape",
        "chk_sync_outbox_retry_time",
        "chk_sync_outbox_processed_time",
        "chk_sync_run_counters_nonnegative",
        "chk_sync_run_result_counts",
        "chk_sync_run_finished_time",
        "chk_sync_conflict_versions_nonnegative",
      ]) {
        expect(up.some((sql) => sql.includes(`CONSTRAINT "${name}"`))).toBe(true);
      }
      const outbox = tableStatement("sync_outbox");
      expect(outbox).toContain(`("payload"->>'operation') IS NOT NULL`);
      expect(outbox).toContain(`("payload"->>'target') IS NOT NULL`);
      expect(outbox).toContain(
        `"public"."is_sync_outbox_string_array"("payload"->'changedFields')`,
      );
      expect(outbox).toContain(`("payload"->>'target') IN ('document', 'bitable')`);
    });

    it("creates the strict immutable changed-fields validator before the outbox table", () => {
      const helper = up.findIndex(
        (sql) =>
          sql.includes(
            'CREATE FUNCTION "public"."is_sync_outbox_string_array"(jsonb)',
          ) &&
          sql.includes("RETURNS boolean LANGUAGE sql IMMUTABLE STRICT") &&
          sql.includes("jsonb_typeof($1) = 'array'") &&
          sql.includes("jsonb_array_elements($1)") &&
          sql.includes("jsonb_typeof(value) <> 'string'"),
      );
      const outboxTable = up.findIndex((sql) => sql.includes('CREATE TABLE "sync_outbox"'));
      expect(helper).toBeGreaterThanOrEqual(0);
      expect(outboxTable).toBeGreaterThan(helper);
    });

    it("registers the schema parity verifier as an API package command", () => {
      const packageJson: unknown = JSON.parse(
        readFileSync(resolve(__dirname, "../../../package.json"), "utf8"),
      );
      expect(packageJson).toMatchObject({
        scripts: {
          "verify:task-sync-schema":
            "ts-node --transpileOnly scripts/verify-task-sync-schema.ts",
        },
      });
    });

    it("installs a before-update guard for immutable outbox operation data", () => {
      expect(
        up.some(
          (sql) =>
            sql.includes("CREATE FUNCTION") &&
            sql.includes('NEW."payload" IS DISTINCT FROM OLD."payload"') &&
            sql.includes('NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"'),
        ),
      ).toBe(true);
      expect(
        up.some(
          (sql) =>
            sql.includes("CREATE TRIGGER") &&
            sql.includes("BEFORE UPDATE ON \"sync_outbox\""),
        ),
      ).toBe(true);
    });

    it("installs a before-update guard for the frozen conflict snapshot", () => {
      expect(
        up.some(
          (sql) =>
            sql.includes('CREATE FUNCTION "public"."guard_sync_conflict_immutable_columns"') &&
            sql.includes('NEW."fieldName" IS DISTINCT FROM OLD."fieldName"') &&
            sql.includes('NEW."bitableVersion" IS DISTINCT FROM OLD."bitableVersion"') &&
            sql.includes('NEW."detectedAt" IS DISTINCT FROM OLD."detectedAt"'),
        ),
      ).toBe(true);
      expect(
        up.some(
          (sql) =>
            sql.includes('CREATE TRIGGER "trg_sync_conflict_immutable_columns"') &&
            sql.includes('BEFORE UPDATE ON "sync_conflicts"'),
        ),
      ).toBe(true);
    });

    it("drops trigger, guard function, checks, child tables, parent table, then enums", () => {
      const conflictTrigger = down.findIndex((sql) =>
        sql.includes('DROP TRIGGER "trg_sync_conflict_immutable_columns"'),
      );
      const conflictFunction = down.findIndex((sql) =>
        sql.includes('DROP FUNCTION "public"."guard_sync_conflict_immutable_columns"'),
      );
      const outboxTrigger = down.findIndex((sql) =>
        sql.includes('DROP TRIGGER "trg_sync_outbox_immutable_columns"'),
      );
      const outboxFunction = down.findIndex((sql) =>
        sql.includes('DROP FUNCTION "public"."guard_sync_outbox_immutable_columns"'),
      );
      const payloadCheck = down.findIndex((sql) =>
        sql.includes('DROP CONSTRAINT "chk_sync_outbox_payload_shape"'),
      );
      const conflictTable = down.findIndex((sql) => sql.includes('DROP TABLE "sync_conflicts"'));
      const runTable = down.findIndex((sql) => sql.includes('DROP TABLE "sync_runs"'));
      const bindingTable = down.findIndex((sql) =>
        sql.includes('DROP TABLE "task_sync_bindings"'),
      );
      const stringArrayFunction = down.findIndex((sql) =>
        sql.includes('DROP FUNCTION "public"."is_sync_outbox_string_array"(jsonb)'),
      );
      const firstEnum = down.findIndex((sql) => sql.includes("DROP TYPE"));
      expect(conflictTrigger).toBeGreaterThanOrEqual(0);
      expect(conflictFunction).toBeGreaterThan(conflictTrigger);
      expect(outboxTrigger).toBeGreaterThan(conflictFunction);
      expect(outboxFunction).toBeGreaterThan(outboxTrigger);
      expect(payloadCheck).toBeGreaterThan(outboxFunction);
      expect(conflictTable).toBeGreaterThan(payloadCheck);
      expect(runTable).toBeGreaterThan(conflictTable);
      expect(bindingTable).toBeGreaterThan(runTable);
      expect(stringArrayFunction).toBeGreaterThan(bindingTable);
      expect(firstEnum).toBeGreaterThan(stringArrayFunction);
    });
  });
});
