import { randomUUID } from "node:crypto";

import "reflect-metadata";
import type { TestingModule } from "@nestjs/testing";
import { TypeOrmModule, getDataSourceToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AppDataSource } from "../src/data-source";
import { ALL_ENTITIES } from "../src/entities";
import { createSafeTestingModule } from "../test-support/safe-testing-module";
import { TaskSyncRunFinalizerService } from "../src/modules/task-sync/task-sync-run-finalizer.service";
import { TaskSyncSuccessSinkService } from "../src/modules/task-sync/task-sync-success.sink";
import { TaskSyncModule } from "../src/modules/task-sync/task-sync.module";

type SeededOutboxStatus =
  | "pending"
  | "processing"
  | "retry_wait"
  | "succeeded"
  | "failed"
  | "archived";

interface SeededRun {
  readonly bindingId: string;
  readonly candidateSnapshotId: string;
  readonly runId: string;
  readonly outboxIds: readonly string[];
}

function databaseUrl(): string {
  const configured = AppDataSource.options.url;
  if (typeof configured !== "string" || configured.trim().length === 0) {
    throw new Error("DATABASE_URL is required for the finalizer suite");
  }
  return configured;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

function quoteDatabase(database: string): string {
  if (!/^task_sync_finalizer_[0-9a-f]+$/u.test(database)) {
    throw new Error("Unsafe finalizer test database name");
  }
  return `"${database}"`;
}

describe("TaskSync accepted snapshot finalization (real PostgreSQL)", () => {
  jest.setTimeout(120_000);

  const database = `task_sync_finalizer_${randomUUID().replaceAll("-", "")}`;
  let admin: DataSource;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let finalizer: TaskSyncRunFinalizerService;
  let successSink: TaskSyncSuccessSinkService;
  let sequence = 0;

  beforeAll(async () => {
    const baseUrl = databaseUrl();
    admin = new DataSource({ type: "postgres", url: baseUrl, entities: [] });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${quoteDatabase(database)}`);
    const url = databaseUrlFor(baseUrl, database);
    const setup = new DataSource({
      type: "postgres",
      url,
      entities: ALL_ENTITIES,
      migrations: AppDataSource.options.migrations,
      synchronize: false,
    });
    await setup.initialize();
    await setup.runMigrations({ transaction: "each" });
    await setup.destroy();
    moduleRef = await createSafeTestingModule({
      imports: [
        TypeOrmModule.forRoot({ type: "postgres", url, entities: ALL_ENTITIES }),
        TaskSyncModule,
      ],
    }).compile();
    await moduleRef.init();
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    finalizer = moduleRef.get(TaskSyncRunFinalizerService);
    successSink = moduleRef.get(TaskSyncSuccessSinkService);
  });

  afterEach(async () => {
    await dataSource.query(
      `TRUNCATE "sync_outbox", "sync_conflict_resolutions", "sync_conflicts", "sync_runs", "sync_snapshots", "task_sync_bindings", "tasks", "task_types", "members" CASCADE`,
    );
  });

  afterAll(async () => {
    if (moduleRef) await moduleRef.close();
    if (admin?.isInitialized) {
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabase(database)} WITH (FORCE)`);
      await admin.destroy();
    }
  });

  async function seedRun(
    statuses: readonly SeededOutboxStatus[],
    options: { readonly unresolvedConflict?: boolean; readonly startedAt?: Date } = {},
  ): Promise<SeededRun> {
    sequence += 1;
    const memberId = randomUUID();
    const taskTypeId = randomUUID();
    const taskId = randomUUID();
    const bindingId = randomUUID();
    const candidateSnapshotId = randomUUID();
    const runId = randomUUID();
    const marker = `${sequence}-${runId}`;
    await dataSource.query(
      `INSERT INTO "members" (
        "id","name","studentId","grade","phone","department","baseRole","status","authProvider"
      ) VALUES ($1,'Finalizer Member',$2,'2026',$3,'video','staff','active','invite_code')`,
      [memberId, `finalizer-${marker}`, `13${String(sequence).padStart(9, "0")}`],
    );
    await dataSource.query(
      `INSERT INTO "task_types" ("id","code","displayName","deliveryReviewMode")
       VALUES ($1,$2,'Finalizer Type','department_head_only')`,
      [taskTypeId, `finalizer-${marker}`],
    );
    await dataSource.query(
      `INSERT INTO "tasks" (
        "id","taskNo","title","taskTypeId","shootStartAt","shootLocation",
        "deliverableType","deliverableDeadline","priority","sourceChannel","createdByMemberId"
      ) VALUES ($1,$2,'Finalizer Task',$3,clock_timestamp(),'test','document',
        clock_timestamp()+interval '1 day','medium','web_manual',$4)`,
      [taskId, `TASK-${marker}`, taskTypeId, memberId],
    );
    await dataSource.query(
      `INSERT INTO "task_sync_bindings" ("id","taskId") VALUES ($1,$2)`,
      [bindingId, taskId],
    );
    await dataSource.query(
      `INSERT INTO "sync_snapshots" (
        "id","bindingId","generation","normalizedFields","erpVersion",
        "documentRevision","bitableFingerprint"
      ) VALUES ($1,$2,1,$3::jsonb,0,0,repeat('1',64))`,
      [
        candidateSnapshotId,
        bindingId,
        JSON.stringify({ schemaVersion: 1, fields: { title: `candidate-${marker}` } }),
      ],
    );
    await dataSource.query(
      `INSERT INTO "sync_runs" (
        "id","bindingId","baseGeneration","candidateSnapshotId","candidateGeneration",
        "scope","source","status","attemptedCount","conflictCount","startedAt"
      ) VALUES ($1,$2,0,$3,1,'full','system','pending',$4,$5,$6)`,
      [
        runId,
        bindingId,
        candidateSnapshotId,
        statuses.length + (options.unresolvedConflict ? 1 : 0),
        options.unresolvedConflict ? 1 : 0,
        options.startedAt ?? new Date(`2026-01-01T00:00:${String(sequence).padStart(2, "0")}.000Z`),
      ],
    );
    if (options.unresolvedConflict) {
      await dataSource.query(
        `INSERT INTO "sync_conflicts" (
          "bindingId","runId","fieldName","erpValue","documentValue","bitableValue",
          "erpVersion","documentVersion","bitableVersion"
        ) VALUES ($1,$2,'title','"erp"'::jsonb,'"document"'::jsonb,'"bitable"'::jsonb,1,1,1)`,
        [bindingId, runId],
      );
    }
    const outboxIds: string[] = [];
    for (const [index, status] of statuses.entries()) {
      const outboxId = randomUUID();
      outboxIds.push(outboxId);
      await dataSource.query(
        `INSERT INTO "sync_outbox" (
          "id","bindingId","runId","generation","desiredPatch","operation","payload","idempotencyKey"
        ) VALUES ($1,$2,$3,1,$4::jsonb,'upsert',$5::jsonb,$6)`,
        [
          outboxId,
          bindingId,
          runId,
          JSON.stringify({ title: `candidate-${index}` }),
          JSON.stringify({ operation: "upsert", target: "document", changedFields: ["title"] }),
          `finalizer-${runId}-${index}`,
        ],
      );
      await setOutboxStatus(outboxId, status);
    }
    return Object.freeze({
      bindingId,
      candidateSnapshotId,
      runId,
      outboxIds: Object.freeze(outboxIds),
    });
  }

  async function setOutboxStatus(outboxId: string, status: SeededOutboxStatus): Promise<void> {
    if (status === "pending") return;
    if (status === "processing") {
      await dataSource.query(
        `UPDATE "sync_outbox" SET "status"='processing',"attempts"=1,
          "leaseUntil"=clock_timestamp()+interval '5 minutes',"claimedBy"=$2 WHERE "id"=$1`,
        [outboxId, randomUUID()],
      );
      return;
    }
    if (status === "retry_wait") {
      await dataSource.query(
        `UPDATE "sync_outbox" SET "status"='retry_wait',"attempts"=1,
          "nextAttemptAt"=clock_timestamp()+interval '1 minute',
          "lastErrorSummary"='retry',"lastErrorKind"='server_error',"lastErrorRetriable"=true
         WHERE "id"=$1`,
        [outboxId],
      );
      return;
    }
    if (status === "succeeded") {
      await dataSource.query(
        `UPDATE "sync_outbox" SET "status"='succeeded',"attempts"=1,
          "processedAt"=clock_timestamp(),"providerReceipt"='{"revision":1}'::jsonb,
          "nextAttemptAt"=NULL,"lastErrorSummary"=NULL,"lastErrorKind"=NULL,
          "lastErrorRetriable"=NULL,"leaseUntil"=NULL,"claimedBy"=NULL WHERE "id"=$1`,
        [outboxId],
      );
      return;
    }
    if (status === "failed") {
      await dataSource.query(
        `UPDATE "sync_outbox" SET "status"='failed',"attempts"=1,
          "processedAt"=clock_timestamp(),"lastErrorSummary"='terminal',
          "lastErrorKind"='forbidden',"lastErrorRetriable"=false WHERE "id"=$1`,
        [outboxId],
      );
      return;
    }
    await dataSource.query(
      `UPDATE "sync_outbox" SET "status"='archived',"processedAt"=clock_timestamp() WHERE "id"=$1`,
      [outboxId],
    );
  }

  async function runState(runId: string): Promise<Readonly<Record<string, unknown>>> {
    const rows: unknown = await dataSource.query(
      `SELECT "status"::text,"succeededCount","failedCount","conflictCount","finishedAt","errorSummary"
       FROM "sync_runs" WHERE "id"=$1`,
      [runId],
    );
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== "object" || rows[0] === null) {
      throw new Error("Expected exactly one Run row");
    }
    return rows[0] as Readonly<Record<string, unknown>>;
  }

  async function bindingState(bindingId: string): Promise<Readonly<Record<string, unknown>>> {
    const rows: unknown = await dataSource.query(
      `SELECT "currentGeneration","currentSnapshotId" FROM "task_sync_bindings" WHERE "id"=$1`,
      [bindingId],
    );
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== "object" || rows[0] === null) {
      throw new Error("Expected exactly one Binding row");
    }
    return rows[0] as Readonly<Record<string, unknown>>;
  }

  async function bindingStatus(bindingId: string): Promise<string> {
    const rows: unknown = await dataSource.query(
      `SELECT "status"::text FROM "task_sync_bindings" WHERE "id"=$1`,
      [bindingId],
    );
    if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0] !== "object" || rows[0] === null) {
      throw new Error("Expected exactly one Binding status row");
    }
    const status = (rows[0] as { readonly status?: unknown }).status;
    if (typeof status !== "string") throw new Error("Expected Binding status");
    return status;
  }

  it("advances the accepted Binding exactly to an immutable all-succeeded candidate", async () => {
    const seeded = await seedRun(["succeeded", "succeeded"]);
    const candidateBefore = await dataSource.query(`SELECT * FROM "sync_snapshots" WHERE "id"=$1`, [seeded.candidateSnapshotId]);

    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(true);

    expect(await bindingState(seeded.bindingId)).toEqual({
      currentGeneration: 1,
      currentSnapshotId: seeded.candidateSnapshotId,
    });
    expect(await runState(seeded.runId)).toMatchObject({
      status: "succeeded",
      succeededCount: 2,
      failedCount: 0,
      conflictCount: 0,
      finishedAt: expect.any(Date),
      errorSummary: null,
    });
    expect(await dataSource.query(`SELECT * FROM "sync_snapshots" WHERE "id"=$1`, [seeded.candidateSnapshotId]))
      .toEqual(candidateBefore);
  });

  it("leaves a Run pending while an Outbox is pending", async () => {
    const seeded = await seedRun(["succeeded", "pending"]);
    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(false);
    expect(await runState(seeded.runId)).toMatchObject({ status: "pending", finishedAt: null });
    expect(await bindingState(seeded.bindingId)).toEqual({ currentGeneration: 0, currentSnapshotId: null });
  });

  it("leaves a Run pending while an Outbox waits to retry", async () => {
    const seeded = await seedRun(["succeeded", "retry_wait"]);
    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(false);
    expect(await runState(seeded.runId)).toMatchObject({ status: "pending", finishedAt: null });
    expect(await bindingState(seeded.bindingId)).toEqual({ currentGeneration: 0, currentSnapshotId: null });
  });

  it("leaves a Run pending while an Outbox is processing", async () => {
    const seeded = await seedRun(["succeeded", "processing"]);
    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(false);
    expect(await runState(seeded.runId)).toMatchObject({ status: "pending", finishedAt: null });
    expect(await bindingState(seeded.bindingId)).toEqual({ currentGeneration: 0, currentSnapshotId: null });
  });

  it("marks any terminally failed delivery failed without advancing the Binding", async () => {
    const seeded = await seedRun(["succeeded", "failed", "processing"]);
    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(false);
    expect(await runState(seeded.runId)).toMatchObject({ status: "pending", finishedAt: null });
    await setOutboxStatus(seeded.outboxIds[2], "succeeded");
    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(true);
    expect(await runState(seeded.runId)).toMatchObject({
      status: "failed",
      succeededCount: 2,
      failedCount: 1,
      finishedAt: expect.any(Date),
    });
    expect(await bindingState(seeded.bindingId)).toEqual({ currentGeneration: 0, currentSnapshotId: null });
  });

  it("marks an archived uncompleted delivery failed instead of accepting or blocking forever", async () => {
    const seeded = await seedRun(["succeeded", "archived"]);
    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(true);
    expect(await runState(seeded.runId)).toMatchObject({
      status: "failed",
      succeededCount: 1,
      failedCount: 1,
      finishedAt: expect.any(Date),
      errorSummary: "Task sync delivery was archived before successful settlement",
    });
    expect(await bindingState(seeded.bindingId)).toEqual({ currentGeneration: 0, currentSnapshotId: null });
  });

  it("marks a Run with an unresolved conflict conflicted without advancing", async () => {
    const seeded = await seedRun(["succeeded", "pending"], { unresolvedConflict: true });
    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(false);
    expect(await runState(seeded.runId)).toMatchObject({ status: "pending", finishedAt: null });
    await setOutboxStatus(seeded.outboxIds[1], "succeeded");
    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(true);
    expect(await runState(seeded.runId)).toMatchObject({
      status: "conflicted",
      succeededCount: 2,
      conflictCount: 1,
      finishedAt: expect.any(Date),
    });
    expect(await bindingState(seeded.bindingId)).toEqual({ currentGeneration: 0, currentSnapshotId: null });
    expect(await bindingStatus(seeded.bindingId)).toBe("conflicted");
    const conflicts = await dataSource.query(
      `SELECT "id" FROM "sync_conflicts" WHERE "runId"=$1`,
      [seeded.runId],
    );
    const members = await dataSource.query(
      `SELECT "createdByMemberId" AS "memberId" FROM "tasks"
       WHERE "id"=(SELECT "taskId" FROM "task_sync_bindings" WHERE "id"=$1)`,
      [seeded.bindingId],
    );
    await dataSource.query(
      `INSERT INTO "sync_conflict_resolutions" (
         "conflictId","decision","chosenSource","resolvedValue","resolvedByMemberId"
       ) VALUES ($1,'choose_source','erp','"erp"'::jsonb,$2)`,
      [conflicts[0].id, members[0].memberId],
    );

    await expect(finalizer.resolveBindingConflict(seeded.bindingId)).resolves.toBe(true);

    expect(await bindingStatus(seeded.bindingId)).toBe("active");
  });

  it("turns a stale accepted-base CAS into a truthful conflict without overwriting", async () => {
    const seeded = await seedRun(["succeeded"]);
    const newerSnapshotId = randomUUID();
    await dataSource.query(
      `INSERT INTO "sync_snapshots" (
        "id","bindingId","generation","normalizedFields","erpVersion","documentRevision","bitableFingerprint"
      ) VALUES ($1,$2,2,'{"schemaVersion":1,"fields":{"title":"newer"}}'::jsonb,0,0,repeat('2',64))`,
      [newerSnapshotId, seeded.bindingId],
    );
    await dataSource.query(
      `UPDATE "task_sync_bindings" SET "currentGeneration"=2,"currentSnapshotId"=$2 WHERE "id"=$1`,
      [seeded.bindingId, newerSnapshotId],
    );

    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(true);

    expect(await bindingState(seeded.bindingId)).toEqual({ currentGeneration: 2, currentSnapshotId: newerSnapshotId });
    expect(await runState(seeded.runId)).toMatchObject({
      status: "conflicted",
      finishedAt: expect.any(Date),
      errorSummary: "Task sync accepted base changed before finalization",
    });
  });

  it("makes duplicate finalization a no-op after the first terminal transition", async () => {
    const seeded = await seedRun(["succeeded"]);
    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(true);
    const firstRun = await runState(seeded.runId);
    const firstBinding = await bindingState(seeded.bindingId);
    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(false);
    expect(await runState(seeded.runId)).toEqual(firstRun);
    expect(await bindingState(seeded.bindingId)).toEqual(firstBinding);
  });

  it("accepts a naturally converged candidate that required no Outbox delivery", async () => {
    const seeded = await seedRun([]);
    await expect(finalizer.finalizeRun(seeded.runId)).resolves.toBe(true);
    expect(await runState(seeded.runId)).toMatchObject({
      status: "succeeded",
      succeededCount: 0,
      failedCount: 0,
      conflictCount: 0,
      finishedAt: expect.any(Date),
    });
    expect(await bindingState(seeded.bindingId)).toEqual({
      currentGeneration: 1,
      currentSnapshotId: seeded.candidateSnapshotId,
    });
  });

  it("locates the owning Run only from a durably succeeded Outbox", async () => {
    const pending = await seedRun(["pending"]);
    await successSink.reportSuccessfulSettlement(pending.outboxIds[0]);
    expect(await runState(pending.runId)).toMatchObject({ status: "pending", finishedAt: null });
    await setOutboxStatus(pending.outboxIds[0], "succeeded");
    await successSink.reportSuccessfulSettlement(pending.outboxIds[0]);
    expect(await runState(pending.runId)).toMatchObject({ status: "succeeded", finishedAt: expect.any(Date) });
    expect(await bindingState(pending.bindingId)).toEqual({
      currentGeneration: 1,
      currentSnapshotId: pending.candidateSnapshotId,
    });
  });

  it("repairs missed terminal Runs in deterministic bounded order after the settlement crash window", async () => {
    const first = await seedRun(["succeeded"], { startedAt: new Date("2026-01-01T00:00:01.000Z") });
    const second = await seedRun(["failed"], { startedAt: new Date("2026-01-01T00:00:02.000Z") });
    const blocked = await seedRun(["processing"], { startedAt: new Date("2026-01-01T00:00:00.000Z") });

    await expect(successSink.reconcileMissedSuccessfulRuns(1)).resolves.toBe(1);
    expect(await runState(first.runId)).toMatchObject({ status: "succeeded", finishedAt: expect.any(Date) });
    expect(await runState(second.runId)).toMatchObject({ status: "pending", finishedAt: null });
    expect(await runState(blocked.runId)).toMatchObject({ status: "pending", finishedAt: null });

    await expect(successSink.reconcileMissedSuccessfulRuns(1)).resolves.toBe(1);
    expect(await runState(second.runId)).toMatchObject({ status: "failed", finishedAt: expect.any(Date) });
    expect(await runState(blocked.runId)).toMatchObject({ status: "pending", finishedAt: null });
    await expect(successSink.reconcileMissedSuccessfulRuns(1)).resolves.toBe(0);
  });
});
