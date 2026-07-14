import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource, QueryFailedError, type QueryRunner } from "typeorm";
import { AppDataSource } from "../src/data-source";
import { CompleteTaskSyncReconciliation1783350000000 } from "../src/migrations/1783350000000-complete-task-sync-reconciliation";

function databaseUrl(): string {
  const value = AppDataSource.options.url;
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("DATABASE_URL is required for the real PostgreSQL migration suite");
  }
  return value;
}

function quoteSchema(schema: string): string {
  if (!/^task_sync_production_mig_[0-9a-f]+$/u.test(schema)) {
    throw new Error("Unsafe test schema name");
  }
  return `"${schema}"`;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pgCode(error: unknown): string | undefined {
  if (!(error instanceof QueryFailedError)) return undefined;
  const driverError: unknown = Reflect.get(error, "driverError");
  return isRecord(driverError) && typeof driverError.code === "string"
    ? driverError.code
    : undefined;
}

function pgMessage(error: unknown): string | undefined {
  if (!(error instanceof QueryFailedError)) return undefined;
  const driverError: unknown = Reflect.get(error, "driverError");
  return isRecord(driverError) && typeof driverError.message === "string"
    ? driverError.message
    : undefined;
}

async function expectPgFailure(
  operation: Promise<unknown>,
  code: string,
  message?: string,
): Promise<void> {
  let failure: unknown;
  try {
    await operation;
  } catch (error: unknown) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(QueryFailedError);
  expect(pgCode(failure)).toBe(code);
  if (message !== undefined) expect(pgMessage(failure)).toBe(message);
}

interface LegacyFacts {
  readonly bindingId: string;
  readonly snapshotId: string;
  readonly runId: string;
  readonly outboxId: string;
}

describe("CompleteTaskSyncReconciliation migration (real PostgreSQL)", () => {
  jest.setTimeout(30_000);

  let dataSource: DataSource;
  let runner: QueryRunner;
  let schema: string;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: "postgres",
      url: databaseUrl(),
      entities: [],
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();
  });

  beforeEach(async () => {
    schema = `task_sync_production_mig_${randomUUID().replaceAll("-", "")}`;
    runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.query(`CREATE SCHEMA ${quoteSchema(schema)}`);
    await runner.query(`SET search_path TO ${quoteSchema(schema)}, public`);
    await createLegacySchema();
  });

  afterEach(async () => {
    try {
      if (runner?.isTransactionActive) await runner.rollbackTransaction();
      if (runner && !runner.isReleased) await runner.release();
    } finally {
      await dataSource.query(`DROP SCHEMA IF EXISTS ${quoteSchema(schema)} CASCADE`);
    }
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
  });

  async function createLegacySchema(): Promise<void> {
    await runner.query(
      `CREATE TYPE "notification_trigger_event_enum" AS ENUM(
        'task_dispatched', 'task_accepted', 'task_due_soon', 'task_overdue',
        'task_review', 'task_reassigned', 'task_rework', 'handoff',
        'equipment_due', 'project_milestone', 'recruitment_result', 'duty_shift',
        'daily_digest', 'remind_report_to_requester', 'task_sync_incident'
      )`,
    );
    await runner.query(
      `CREATE TYPE "notification_recipient_role_enum" AS ENUM(
        'assignee', 'creator', 'department_head', 'chair', 'instructor',
        'project_leader', 'equipment_manager'
      )`,
    );
    await runner.query(
      `CREATE TYPE "notification_channel_name_enum" AS ENUM(
        'feishu', 'dingtalk', 'wecom', 'in_app', 'sms', 'email'
      )`,
    );
    await runner.query(
      `CREATE TYPE "notification_aggregation_mode_enum" AS ENUM('realtime', 'daily_digest')`,
    );
    await runner.query(
      `CREATE TABLE "notification_rules" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "triggerEvent" "notification_trigger_event_enum" NOT NULL,
        "recipientRoleScope" "notification_recipient_role_enum"[] NOT NULL,
        "channelsInOrder" "notification_channel_name_enum"[] NOT NULL,
        "quietHoursRespected" boolean NOT NULL DEFAULT true,
        "aggregationMode" "notification_aggregation_mode_enum" NOT NULL,
        CONSTRAINT "PK_notification_rules_id" PRIMARY KEY ("id")
      )`,
    );
    await runner.query(
      `CREATE UNIQUE INDEX "idx_notification_rules_trigger_event"
       ON "notification_rules" ("triggerEvent")`,
    );
    await runner.query(
      `CREATE TABLE "notification_records" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "ruleId" uuid NOT NULL,
        CONSTRAINT "PK_notification_records_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_notification_records_ruleId" FOREIGN KEY ("ruleId")
          REFERENCES "notification_rules"("id") ON DELETE RESTRICT
      )`,
    );
    await runner.query(
      `CREATE TABLE "task_sync_bindings" (
        "id" uuid NOT NULL,
        "currentSnapshotId" uuid,
        "currentGeneration" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_task_sync_bindings_id" PRIMARY KEY ("id"),
        CONSTRAINT "chk_task_sync_binding_snapshot_generation" CHECK (
          ("currentGeneration" = 0 AND "currentSnapshotId" IS NULL)
          OR ("currentGeneration" > 0 AND "currentSnapshotId" IS NOT NULL)
        )
      )`,
    );
    await runner.query(
      `CREATE TABLE "sync_snapshots" (
        "id" uuid NOT NULL,
        "bindingId" uuid NOT NULL,
        "generation" integer NOT NULL,
        CONSTRAINT "PK_sync_snapshots_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_sync_snapshots_bindingId" FOREIGN KEY ("bindingId")
          REFERENCES "task_sync_bindings"("id") ON DELETE RESTRICT
      )`,
    );
    await runner.query(
      `CREATE UNIQUE INDEX "uq_sync_snapshots_binding_generation"
       ON "sync_snapshots" ("bindingId", "generation")`,
    );
    await runner.query(
      `CREATE UNIQUE INDEX "uq_sync_snapshots_identity"
       ON "sync_snapshots" ("id", "bindingId", "generation")`,
    );
    await runner.query(
      `ALTER TABLE "task_sync_bindings"
       ADD CONSTRAINT "FK_task_sync_bindings_currentSnapshotIdentity"
       FOREIGN KEY ("currentSnapshotId", "id", "currentGeneration")
       REFERENCES "sync_snapshots"("id", "bindingId", "generation")
       ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await runner.query(
      `CREATE TABLE "sync_runs" (
        "id" uuid NOT NULL,
        "bindingId" uuid NOT NULL,
        CONSTRAINT "PK_sync_runs_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_sync_runs_bindingId" FOREIGN KEY ("bindingId")
          REFERENCES "task_sync_bindings"("id") ON DELETE RESTRICT
      )`,
    );
    await runner.query(
      `CREATE UNIQUE INDEX "uq_sync_runs_id_binding"
       ON "sync_runs" ("id", "bindingId")`,
    );
    await runner.query(
      `CREATE TABLE "sync_outbox" (
        "id" uuid NOT NULL,
        "runId" uuid NOT NULL,
        "bindingId" uuid NOT NULL,
        "generation" integer NOT NULL,
        CONSTRAINT "PK_sync_outbox_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_sync_outbox_run_binding" FOREIGN KEY ("runId", "bindingId")
          REFERENCES "sync_runs"("id", "bindingId") ON DELETE RESTRICT
      )`,
    );
    await runner.query(
      `CREATE TABLE "sync_batches" (
        "id" uuid NOT NULL,
        CONSTRAINT "PK_sync_batches_id" PRIMARY KEY ("id")
      )`,
    );
    await runner.query(
      `INSERT INTO "notification_rules" (
        "triggerEvent", "recipientRoleScope", "channelsInOrder",
        "quietHoursRespected", "aggregationMode"
      ) VALUES ('task_sync_incident', '{}', '{feishu,email}', false, 'realtime')`,
    );
  }

  async function seedLegacyFacts(
    candidateGeneration = 3,
    acceptedGeneration = 1,
  ): Promise<LegacyFacts> {
    const bindingId = randomUUID();
    const acceptedSnapshotId = randomUUID();
    const snapshotId = randomUUID();
    const runId = randomUUID();
    const outboxId = randomUUID();
    await runner.query(`INSERT INTO "task_sync_bindings" ("id") VALUES ($1)`, [bindingId]);
    await runner.query(
      `INSERT INTO "sync_snapshots" ("id", "bindingId", "generation") VALUES ($1, $2, $3)`,
      [snapshotId, bindingId, candidateGeneration],
    );
    if (acceptedGeneration > 0) {
      await runner.query(
        `INSERT INTO "sync_snapshots" ("id", "bindingId", "generation") VALUES ($1, $2, $3)`,
        [acceptedSnapshotId, bindingId, acceptedGeneration],
      );
      await runner.query(
        `UPDATE "task_sync_bindings"
         SET "currentSnapshotId" = $2, "currentGeneration" = $3
         WHERE "id" = $1`,
        [bindingId, acceptedSnapshotId, acceptedGeneration],
      );
    }
    await runner.query(`INSERT INTO "sync_runs" ("id", "bindingId") VALUES ($1, $2)`, [
      runId,
      bindingId,
    ]);
    await runner.query(
      `INSERT INTO "sync_outbox" ("id", "runId", "bindingId", "generation")
       VALUES ($1, $2, $3, $4)`,
      [outboxId, runId, bindingId, candidateGeneration],
    );
    return { bindingId, snapshotId, runId, outboxId };
  }

  async function migrateUp(): Promise<void> {
    await runner.startTransaction();
    try {
      await new CompleteTaskSyncReconciliation1783350000000().up(runner);
      await runner.commitTransaction();
    } catch (error: unknown) {
      await runner.rollbackTransaction();
      throw error;
    }
  }

  async function migrateDown(): Promise<void> {
    await runner.startTransaction();
    try {
      await new CompleteTaskSyncReconciliation1783350000000().down(runner);
      await runner.commitTransaction();
    } catch (error: unknown) {
      await runner.rollbackTransaction();
      throw error;
    }
  }

  async function enumLabels(): Promise<string[]> {
    const rows: unknown = await runner.query(
      `SELECT value."enumlabel" AS "label"
       FROM "pg_type" AS type
       JOIN "pg_enum" AS value ON value."enumtypid" = type."oid"
       JOIN "pg_namespace" AS namespace ON namespace."oid" = type."typnamespace"
       WHERE namespace."nspname" = $1
         AND type."typname" = 'notification_trigger_event_enum'
       ORDER BY value."enumsortorder"`,
      [schema],
    );
    if (!Array.isArray(rows)) throw new Error("Expected enum rows");
    return rows.map((row) => {
      if (!isRecord(row) || typeof row.label !== "string") throw new Error("Expected enum label");
      return row.label;
    });
  }

  it("backfills real accepted generations including the initial zero ancestor", async () => {
    const facts = await seedLegacyFacts(3);
    const initial = await seedLegacyFacts(1, 0);

    await migrateUp();

    await expect(
      runner.query(
        `SELECT "baseGeneration", "candidateSnapshotId", "candidateGeneration"
         FROM "sync_runs" WHERE "id" = $1`,
        [facts.runId],
      ),
    ).resolves.toEqual([
      { baseGeneration: 1, candidateSnapshotId: facts.snapshotId, candidateGeneration: 3 },
    ]);
    await expect(
      runner.query(
        `SELECT "baseGeneration", "candidateSnapshotId", "candidateGeneration"
         FROM "sync_runs" WHERE "id" = $1`,
        [initial.runId],
      ),
    ).resolves.toEqual([
      { baseGeneration: 0, candidateSnapshotId: initial.snapshotId, candidateGeneration: 1 },
    ]);
  });

  it("fails closed when one legacy run has multiple outbox generations", async () => {
    const facts = await seedLegacyFacts(3);
    const secondSnapshot = randomUUID();
    await runner.query(
      `INSERT INTO "sync_snapshots" ("id", "bindingId", "generation") VALUES ($1, $2, 4)`,
      [secondSnapshot, facts.bindingId],
    );
    await runner.query(
      `INSERT INTO "sync_outbox" ("id", "runId", "bindingId", "generation") VALUES ($1, $2, $3, 4)`,
      [randomUUID(), facts.runId, facts.bindingId],
    );

    await expectPgFailure(
      migrateUp(),
      "23514",
      "sync_run has multiple legacy outbox generations",
    );
  });

  it("fails closed when a run has no unique outbox generation", async () => {
    const bindingId = randomUUID();
    await runner.query(`INSERT INTO "task_sync_bindings" ("id") VALUES ($1)`, [bindingId]);
    await runner.query(`INSERT INTO "sync_runs" ("id", "bindingId") VALUES ($1, $2)`, [
      randomUUID(),
      bindingId,
    ]);

    await expectPgFailure(
      migrateUp(),
      "23514",
      "sync_run candidate identity cannot be reconstructed",
    );
  });

  it("fails closed instead of inventing candidate or accepted snapshot identity", async () => {
    const facts = await seedLegacyFacts(3);
    await runner.query(`DELETE FROM "sync_outbox" WHERE "id" = $1`, [facts.outboxId]);
    await runner.query(`DELETE FROM "sync_snapshots" WHERE "id" = $1`, [facts.snapshotId]);
    await runner.query(
      `INSERT INTO "sync_outbox" ("id", "runId", "bindingId", "generation") VALUES ($1, $2, $3, 9)`,
      [randomUUID(), facts.runId, facts.bindingId],
    );

    await expectPgFailure(
      migrateUp(),
      "23514",
      "sync_run candidate identity cannot be reconstructed",
    );

    await runner.query(
      `INSERT INTO "sync_snapshots" ("id", "bindingId", "generation") VALUES ($1, $2, 9)`,
      [randomUUID(), facts.bindingId],
    );
    await runner.query(
      `ALTER TABLE "task_sync_bindings"
       DROP CONSTRAINT "FK_task_sync_bindings_currentSnapshotIdentity"`,
    );
    await runner.query(
      `UPDATE "task_sync_bindings" SET "currentGeneration" = 2 WHERE "id" = $1`,
      [facts.bindingId],
    );
    await expectPgFailure(
      migrateUp(),
      "23514",
      "sync_run accepted base identity cannot be reconstructed",
    );

  });

  it("enforces a positive candidate generation strictly above a nonnegative base", async () => {
    const facts = await seedLegacyFacts(3);
    await migrateUp();

    await expectPgFailure(
      runner.query(
        `UPDATE "sync_runs" SET "baseGeneration" = "candidateGeneration" WHERE "id" = $1`,
        [facts.runId],
      ),
      "23514",
    );
    await expectPgFailure(
      runner.query(`UPDATE "sync_runs" SET "baseGeneration" = -1 WHERE "id" = $1`, [facts.runId]),
      "23514",
    );
  });

  it("binds the run candidate to the same snapshot, binding and generation", async () => {
    const facts = await seedLegacyFacts(3);
    await migrateUp();
    const differentSnapshotId = randomUUID();
    await runner.query(
      `INSERT INTO "sync_snapshots" ("id", "bindingId", "generation") VALUES ($1, $2, 4)`,
      [differentSnapshotId, facts.bindingId],
    );

    await expectPgFailure(
      runner.query(
        `UPDATE "sync_runs"
         SET "candidateSnapshotId" = $2, "candidateGeneration" = 3
         WHERE "id" = $1`,
        [facts.runId, differentSnapshotId],
      ),
      "23503",
    );
  });

  it("binds every outbox row to the run candidate generation", async () => {
    const facts = await seedLegacyFacts(3);
    await migrateUp();

    await expectPgFailure(
      runner.query(
        `INSERT INTO "sync_outbox" ("id", "runId", "bindingId", "generation")
         VALUES ($1, $2, $3, 4)`,
        [randomUUID(), facts.runId, facts.bindingId],
      ),
      "23503",
    );
  });

  it("backfills stable nonblank request keys and zero recovered count", async () => {
    const batchId = randomUUID();
    await runner.query(`INSERT INTO "sync_batches" ("id") VALUES ($1)`, [batchId]);

    await migrateUp();

    await expect(
      runner.query(`SELECT "requestKey", "recoveredCount" FROM "sync_batches" WHERE "id" = $1`, [batchId]),
    ).resolves.toEqual([{ requestKey: `legacy:${batchId}`, recoveredCount: 0 }]);
  });

  it("enforces unique nonblank batch request keys", async () => {
    await migrateUp();
    await runner.query(
      `INSERT INTO "sync_batches" ("id", "requestKey") VALUES ($1, 'manual:task-1')`,
      [randomUUID()],
    );

    for (const blank of ["   ", "\t", "\n", "\r"] as const) {
      await expectPgFailure(
        runner.query(
          `INSERT INTO "sync_batches" ("id", "requestKey") VALUES ($1, $2)`,
          [randomUUID(), blank],
        ),
        "23514",
      );
    }
    await expectPgFailure(
      runner.query(`INSERT INTO "sync_batches" ("id", "requestKey") VALUES ($1, 'manual:task-1')`, [randomUUID()]),
      "23505",
    );
  });

  it("enforces a nonnegative recovered batch count", async () => {
    await migrateUp();

    await expectPgFailure(
      runner.query(
        `INSERT INTO "sync_batches" ("id", "requestKey", "recoveredCount") VALUES ($1, 'cron:1', -1)`,
        [randomUUID()],
      ),
      "23514",
    );
  });

  it("adds task_sync_report with one ordinary Feishu notification rule", async () => {
    await migrateUp();

    await expect(enumLabels()).resolves.toContain("task_sync_report");
    await expect(
      runner.query(
        `SELECT "recipientRoleScope"::text, "channelsInOrder"::text,
                "quietHoursRespected", "aggregationMode"::text
         FROM "notification_rules" WHERE "triggerEvent" = 'task_sync_report'`,
      ),
    ).resolves.toEqual([
      {
        recipientRoleScope: "{}",
        channelsInOrder: "{feishu}",
        quietHoursRespected: false,
        aggregationMode: "realtime",
      },
    ]);
  });

  it("fails closed before downgrade when report history or production facts exist", async () => {
    await migrateUp();
    const ruleRows: unknown = await runner.query(
      `SELECT "id" FROM "notification_rules" WHERE "triggerEvent" = 'task_sync_report'`,
    );
    if (!Array.isArray(ruleRows) || !isRecord(ruleRows[0]) || typeof ruleRows[0].id !== "string") {
      throw new Error("task_sync_report rule is required");
    }
    await runner.query(`INSERT INTO "notification_records" ("ruleId") VALUES ($1)`, [ruleRows[0].id]);

    await expectPgFailure(
      migrateDown(),
      "23503",
      "production task sync reconciliation facts prevent schema downgrade",
    );

    await runner.query(`DELETE FROM "notification_records"`);
    await runner.query(
      `INSERT INTO "sync_batches" ("id", "requestKey") VALUES ($1, 'cron:production')`,
      [randomUUID()],
    );
    await expectPgFailure(
      migrateDown(),
      "23503",
      "production task sync reconciliation facts prevent schema downgrade",
    );
  });
});
