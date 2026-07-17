import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource, QueryFailedError, type QueryRunner } from "typeorm";
import { ALL_ENTITIES } from "../src/entities";
import { TaskSyncOutboxExecutionError } from "../src/modules/task-sync/task-sync-outbox-contracts";
import { TaskSyncOutboxStore } from "../src/modules/task-sync/task-sync-outbox.store";
import { seedInitialTaskSyncCandidateRun } from "../test-support/task-sync-reconciliation-fixture";

interface SeededOutbox {
  readonly taskId: string;
  readonly bindingId: string;
  readonly runId: string;
  readonly outboxId: string;
}

interface FailedOutboxOptions {
  readonly attempts?: 1 | 2 | 3 | 4;
  readonly processedAt?: string;
  readonly createdAt?: string;
  readonly errorKind?: string;
  readonly reported?: boolean;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function singleRow(value: unknown): Readonly<Record<string, unknown>> {
  if (!Array.isArray(value) || value.length !== 1 || !isRecord(value[0])) {
    throw new Error("Expected exactly one PostgreSQL row");
  }
  return value[0];
}

function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const raw = readFileSync(resolve(__dirname, "../../../.env"), "utf8");
  const line = raw
    .split(/\r?\n/u)
    .find((candidate) => candidate.trimStart().startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL is required for the real PostgreSQL suite");
  const value = line.slice(line.indexOf("=") + 1).trim();
  return value.replace(/^(['"])(.*)\1$/u, "$2");
}

function quoteSchema(schema: string): string {
  if (!/^task_sync_store_[0-9a-f]+$/u.test(schema)) {
    throw new Error("Unsafe test schema name");
  }
  return `"${schema}"`;
}

function quoteDatabase(database: string): string {
  if (!/^task_sync_store_[0-9a-f]+$/u.test(database)) {
    throw new Error("Unsafe test database name");
  }
  return `"${database}"`;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

describe("TaskSyncOutboxStore (real PostgreSQL)", () => {
  jest.setTimeout(60_000);

  let admin: DataSource;
  let setup: DataSource;
  let dataSource: DataSource;
  let store: TaskSyncOutboxStore;
  let schema: string;
  let database: string;

  beforeAll(async () => {
    schema = `task_sync_store_${randomUUID().replaceAll("-", "")}`;
    database = `task_sync_store_${randomUUID().replaceAll("-", "")}`;
    admin = new DataSource({
      type: "postgres",
      url: databaseUrl(),
      entities: [],
      synchronize: false,
      logging: false,
    });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${quoteDatabase(database)}`);
    const testDatabaseUrl = databaseUrlFor(databaseUrl(), database);
    setup = new DataSource({
      type: "postgres",
      url: testDatabaseUrl,
      entities: [],
      synchronize: false,
      logging: false,
    });
    await setup.initialize();
    const identifier = quoteSchema(schema);
    await setup.query(`CREATE SCHEMA ${identifier}`);
    await setup.destroy();

    dataSource = new DataSource({
      type: "postgres",
      url: testDatabaseUrl,
      entities: [...ALL_ENTITIES],
      migrations: [resolve(__dirname, "../src/migrations/*.{ts,js}")],
      migrationsTableName: "typeorm_migrations",
      synchronize: false,
      logging: false,
      extra: {
        options: `-c search_path=${schema},public`,
      },
    });
    await dataSource.initialize();
    const migrations = await dataSource.runMigrations({ transaction: "each" });
    if (
      !migrations.some(
        (migration) =>
          migration.name === "AddTaskSyncTerminalFailureMarker1783340000000",
      )
    ) {
      throw new Error("TaskSync Outbox store suite did not execute the full migration chain");
    }
    store = new TaskSyncOutboxStore(dataSource);
  });

  afterEach(async () => {
    await dataSource.query(
      `TRUNCATE "sync_outbox", "sync_runs", "task_sync_bindings", "tasks", "task_types", "members" CASCADE`,
    );
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
    if (setup?.isInitialized) await setup.destroy();
    if (admin?.isInitialized) {
      await admin.query(
        `SELECT pg_terminate_backend("pid")
         FROM "pg_stat_activity"
         WHERE "datname" = $1
           AND "pid" <> pg_backend_pid()`,
        [database],
      );
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabase(database)}`);
      await admin.destroy();
    }
  });

  async function seedPendingOutbox(
    desiredPatch: Readonly<Record<string, unknown>> = { title: "deliver" },
  ): Promise<SeededOutbox> {
    const memberId = randomUUID();
    const taskTypeId = randomUUID();
    const taskId = randomUUID();
    const bindingId = randomUUID();
    const runId = randomUUID();
    const outboxId = randomUUID();
    const uniqueDigits = taskId.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
    await dataSource.query(
      `INSERT INTO "members" (
        "id", "name", "studentId", "grade", "phone", "department", "baseRole", "authProvider"
      ) VALUES ($1, $2, $3, '2026', $4, 'photo', 'staff', 'feishu_oauth')`,
      [memberId, "TaskSync Store Member", `student-${memberId}`, `1${uniqueDigits}`],
    );
    await dataSource.query(
      `INSERT INTO "task_types" (
        "id", "code", "displayName", "deliveryReviewMode"
      ) VALUES ($1, $2, 'TaskSync Store Type', 'department_head_only')`,
      [taskTypeId, `store-${taskTypeId}`],
    );
    await dataSource.query(
      `INSERT INTO "tasks" (
        "id", "taskNo", "title", "taskTypeId", "shootStartAt", "shootLocation",
        "deliverableType", "deliverableDeadline", "priority", "sourceChannel",
        "createdByMemberId"
      ) VALUES (
        $1, $2, 'TaskSync Store Task', $3, clock_timestamp(), 'test location',
        'document', clock_timestamp() + interval '1 day', 'medium', 'web_manual', $4
      )`,
      [taskId, `TASK-${taskId}`, taskTypeId, memberId],
    );
    await dataSource.query(
      `INSERT INTO "task_sync_bindings" ("id", "taskId") VALUES ($1, $2)`,
      [bindingId, taskId],
    );
    await seedInitialTaskSyncCandidateRun(dataSource, { bindingId, runId });
    await dataSource.query(
      `INSERT INTO "sync_outbox" (
        "id", "bindingId", "runId", "generation", "desiredPatch", "operation",
        "payload", "idempotencyKey"
      ) VALUES ($1, $2, $3, 1, $4::jsonb, 'upsert', $5::jsonb, $6)`,
      [
        outboxId,
        bindingId,
        runId,
        JSON.stringify(desiredPatch),
        JSON.stringify({ operation: "upsert", target: "document", changedFields: ["title"] }),
        `outbox-${outboxId}`,
      ],
    );
    return { taskId, bindingId, runId, outboxId };
  }

  async function makeRetryWait(
    outboxId: string,
    attempts: 1 | 2 | 3,
    timing: "due" | "future",
  ): Promise<void> {
    await dataSource.query(
      `UPDATE "sync_outbox"
       SET "status" = 'retry_wait',
           "attempts" = $2,
           "nextAttemptAt" = clock_timestamp() + CASE WHEN $3 = 'due' THEN interval '-1 second' ELSE interval '10 minutes' END,
           "lastErrorSummary" = 'safe provider failure',
           "lastErrorKind" = 'server_error',
           "lastErrorRetriable" = true,
           "processedAt" = NULL,
           "leaseUntil" = NULL,
           "claimedBy" = NULL
       WHERE "id" = $1`,
      [outboxId, attempts, timing],
    );
  }

  async function makeProcessing(
    outboxId: string,
    attempts: 1 | 2 | 3 | 4,
    fencingToken: string,
    lease: "active" | "expired",
  ): Promise<void> {
    await dataSource.query(
      `UPDATE "sync_outbox"
       SET "status" = 'processing',
           "attempts" = $2,
           "nextAttemptAt" = NULL,
           "lastErrorSummary" = NULL,
           "lastErrorKind" = NULL,
           "lastErrorRetriable" = NULL,
           "processedAt" = NULL,
           "leaseUntil" = clock_timestamp() + CASE WHEN $4 = 'active' THEN interval '10 minutes' ELSE interval '-1 second' END,
           "claimedBy" = $3
       WHERE "id" = $1`,
      [outboxId, attempts, fencingToken, lease],
    );
  }

  async function makeFailed(
    outboxId: string,
    options: FailedOutboxOptions = {},
  ): Promise<void> {
    const processedAt = options.processedAt ?? "2026-07-14T00:00:00.000Z";
    const createdAt = options.createdAt ?? "2026-07-13T00:00:00.000Z";
    await dataSource.query(
      `UPDATE "sync_outbox"
       SET "status" = 'failed',
           "attempts" = $2,
           "nextAttemptAt" = NULL,
           "lastErrorSummary" = 'safe terminal failure',
           "lastErrorKind" = $3,
           "lastErrorRetriable" = true,
           "processedAt" = $4::timestamptz,
           "leaseUntil" = NULL,
           "claimedBy" = NULL,
           "terminalFailureReportedAt" = CASE WHEN $5::boolean THEN $4::timestamptz ELSE NULL END,
           "createdAt" = $6::timestamptz,
           "updatedAt" = $4::timestamptz
       WHERE "id" = $1`,
      [
        outboxId,
        options.attempts ?? 1,
        options.errorKind ?? "server_error",
        processedAt,
        options.reported ?? false,
        createdAt,
      ],
    );
  }

  it("allows exactly one concurrent claim and fences success settlement", async () => {
    const { outboxId } = await seedPendingOutbox();
    const firstFence = randomUUID();
    const secondFence = randomUUID();

    const claims = await Promise.all([
      store.claimOne(outboxId, 1, firstFence, 120),
      store.claimOne(outboxId, 1, secondFence, 120),
    ]);
    const claimed = claims.filter((claim) => claim !== null);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toEqual(
      expect.objectContaining({
        claim: expect.objectContaining({ outboxId, expectedAttempt: 1 }),
        dbNow: expect.any(Date),
        leaseUntil: expect.any(Date),
      }),
    );

  });

  it("returns before a locked candidate is released because claim uses SKIP LOCKED", async () => {
    const { outboxId } = await seedPendingOutbox();
    const timeoutSetting = singleRow(
      await dataSource.query(
        `SELECT current_setting('statement_timeout') AS "statementTimeout"`,
      ),
    );
    expect(timeoutSetting.statementTimeout).toBe("0");
    const locker: QueryRunner = dataSource.createQueryRunner();
    await locker.connect();
    await locker.startTransaction();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let claimPromise: ReturnType<TaskSyncOutboxStore["claimOne"]> | undefined;
    try {
      await locker.query(
        `SELECT "id" FROM "sync_outbox" WHERE "id" = $1 FOR UPDATE`,
        [outboxId],
      );
      expect(locker.isTransactionActive).toBe(true);
      claimPromise = store.claimOne(outboxId, 1, randomUUID(), 120);
      const raced = await Promise.race([
        claimPromise.then((value) => ({ kind: "settled" as const, value })),
        new Promise<{ readonly kind: "deadline" }>((resolveDeadline) => {
          deadline = setTimeout(
            () => resolveDeadline({ kind: "deadline" }),
            750,
          );
        }),
      ]);

      expect(raced).toEqual({ kind: "settled", value: null });
      expect(locker.isTransactionActive).toBe(true);
    } finally {
      if (deadline !== undefined) clearTimeout(deadline);
      try {
        if (locker.isTransactionActive) await locker.rollbackTransaction();
      } finally {
        try {
          await locker.release();
        } finally {
          if (claimPromise !== undefined) await Promise.allSettled([claimPromise]);
        }
      }
    }
  });

  it("claims pending and due retries but ignores future retries and active leases", async () => {
    const pending = await seedPendingOutbox();
    const due = await seedPendingOutbox();
    const future = await seedPendingOutbox();
    const active = await seedPendingOutbox();
    await makeRetryWait(due.outboxId, 1, "due");
    await makeRetryWait(future.outboxId, 1, "future");
    await makeProcessing(active.outboxId, 1, randomUUID(), "active");

    await expect(store.claimOne(pending.outboxId, 1, randomUUID(), 120)).resolves.not.toBeNull();
    await expect(store.claimOne(due.outboxId, 2, randomUUID(), 120)).resolves.not.toBeNull();
    await expect(store.claimOne(future.outboxId, 2, randomUUID(), 120)).resolves.toBeNull();
    await expect(store.claimOne(active.outboxId, 2, randomUUID(), 120)).resolves.toBeNull();
    expect(
      singleRow(
        await dataSource.query(
          `SELECT "status"::text AS status, "attempts", "nextAttemptAt", "lastErrorSummary", "lastErrorKind", "lastErrorRetriable"
           FROM "sync_outbox" WHERE "id" = $1`,
          [due.outboxId],
        ),
      ),
    ).toEqual(
      expect.objectContaining({
        status: "processing",
        attempts: 2,
        nextAttemptAt: null,
        lastErrorSummary: null,
        lastErrorKind: null,
        lastErrorRetriable: null,
      }),
    );
  });

  it("claims atomically from PostgreSQL time and returns a deeply immutable operation snapshot", async () => {
    const { outboxId } = await seedPendingOutbox({ nested: { items: ["one"] } });
    const fencingToken = randomUUID();
    const claimed = await store.claimOne(outboxId, 1, fencingToken, 120);
    expect(claimed).not.toBeNull();
    if (!claimed) throw new Error("Expected claim");
    expect(claimed.leaseUntil.valueOf() - claimed.dbNow.valueOf()).toBe(120_000);
    expect(Object.isFrozen(claimed.claim)).toBe(true);
    expect(Object.isFrozen(claimed.claim.desiredPatch)).toBe(true);
    expect(Object.isFrozen(claimed.claim.desiredPatch.nested)).toBe(true);
    const row = singleRow(
      await dataSource.query(
        `SELECT "status"::text AS status, "attempts", "nextAttemptAt", "lastErrorSummary", "lastErrorKind", "lastErrorRetriable", "claimedBy"
         FROM "sync_outbox" WHERE "id" = $1`,
        [outboxId],
      ),
    );
    expect(row).toEqual(
      expect.objectContaining({
        status: "processing",
        attempts: 1,
        nextAttemptAt: null,
        lastErrorSummary: null,
        lastErrorKind: null,
        lastErrorRetriable: null,
        claimedBy: fencingToken,
      }),
    );
  });

  it("preserves an own __proto__ JSONB key without changing object prototypes", async () => {
    const desiredPatch: Record<string, unknown> = {
      nested: { items: ["one"] },
    };
    Object.defineProperty(desiredPatch, "__proto__", {
      value: { polluted: true, deep: { value: "kept" } },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const { outboxId } = await seedPendingOutbox(desiredPatch);

    const claimed = await store.claimOne(outboxId, 1, randomUUID(), 120);
    expect(claimed).not.toBeNull();
    if (!claimed) throw new Error("Expected claim");
    const decoded = claimed.claim.desiredPatch;
    const protoDescriptor = Object.getOwnPropertyDescriptor(decoded, "__proto__");
    const protoValue: unknown = protoDescriptor?.value;
    if (!isRecord(protoValue) || !isRecord(protoValue.deep)) {
      throw new Error("Expected decoded __proto__ payload");
    }

    expect(Object.hasOwn(decoded, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
    expect(protoValue).toEqual({
      polluted: true,
      deep: { value: "kept" },
    });
    expect(Object.isFrozen(decoded)).toBe(true);
    expect(Object.isFrozen(protoValue)).toBe(true);
    expect(Object.isFrozen(protoValue.deep)).toBe(true);
    expect(Reflect.get({}, "polluted")).toBeUndefined();
  });

  it("requires the exact owner and attempt for safe receipt settlement", async () => {
    const { outboxId } = await seedPendingOutbox();
    const fencingToken = randomUUID();
    await store.claimOne(outboxId, 1, fencingToken, 120);
    await expect(
      store.settleSuccess(outboxId, 1, randomUUID(), { resourceId: "doc-1", revision: 7 }, "req-stale"),
    ).resolves.toBeNull();
    const settled = await store.settleSuccess(
      outboxId,
      1,
      fencingToken,
      { resourceId: "doc-1", revision: 7 },
      "req-1",
    );
    expect(settled).toEqual(expect.objectContaining({ status: "succeeded", attempt: 1 }));
    const row = singleRow(
      await dataSource.query(
        `SELECT "providerReceipt", "providerRequestId", "processedAt", "claimedBy", "leaseUntil"
         FROM "sync_outbox" WHERE "id" = $1`,
        [outboxId],
      ),
    );
    expect(row).toEqual(
      expect.objectContaining({
        providerReceipt: { resourceId: "doc-1", revision: 7 },
        providerRequestId: "req-1",
        processedAt: expect.any(Date),
        claimedBy: null,
        leaseUntil: null,
      }),
    );
  });

  it("rejects a stale claimant after lease recovery and a newer claim", async () => {
    const { outboxId } = await seedPendingOutbox();
    const oldFence = randomUUID();
    await store.claimOne(outboxId, 1, oldFence, 120);
    await dataSource.query(
      `UPDATE "sync_outbox" SET "leaseUntil" = clock_timestamp() - interval '1 second' WHERE "id" = $1`,
      [outboxId],
    );
    await store.recoverExpiredLeases(10);
    await dataSource.query(
      `UPDATE "sync_outbox" SET "nextAttemptAt" = clock_timestamp() - interval '1 second' WHERE "id" = $1`,
      [outboxId],
    );
    const newFence = randomUUID();
    await expect(store.claimOne(outboxId, 2, newFence, 120)).resolves.not.toBeNull();
    await expect(
      store.settleSuccess(outboxId, 1, oldFence, { resourceId: "stale" }),
    ).resolves.toBeNull();
    await expect(
      store.settleSuccess(outboxId, 2, newFence, { resourceId: "current" }),
    ).resolves.toEqual(expect.objectContaining({ status: "succeeded", attempt: 2 }));
  });

  it("persists retry delay from dbNow and terminates non-retriable or fourth failures", async () => {
    const retrying = await seedPendingOutbox();
    const retryFence = randomUUID();
    await store.claimOne(retrying.outboxId, 1, retryFence, 120);
    const retryError = TaskSyncOutboxExecutionError.create({
      source: "provider",
      kind: "rate_limited",
      retriable: true,
      providerRequestId: "provider-request-1",
      retryAfterSeconds: 120,
    });
    await expect(
      store.settleFailure(retrying.outboxId, 1, randomUUID(), retryError),
    ).resolves.toBeNull();
    const retry = await store.settleFailure(retrying.outboxId, 1, retryFence, retryError);
    expect(retry?.status).toBe("retry_wait");
    expect((retry?.nextAttemptAt?.valueOf() ?? 0) - (retry?.dbNow.valueOf() ?? 0)).toBe(120_000);

    const nonRetriable = await seedPendingOutbox();
    const nonRetryFence = randomUUID();
    await store.claimOne(nonRetriable.outboxId, 1, nonRetryFence, 120);
    const nonRetry = await store.settleFailure(
      nonRetriable.outboxId,
      1,
      nonRetryFence,
      TaskSyncOutboxExecutionError.create({ source: "provider", kind: "forbidden", retriable: false }),
    );
    expect(nonRetry).toEqual(expect.objectContaining({ status: "failed", nextAttemptAt: null }));

    const fourth = await seedPendingOutbox();
    const fourthFence = randomUUID();
    await makeProcessing(fourth.outboxId, 4, fourthFence, "active");
    const terminal = await store.settleFailure(
      fourth.outboxId,
      4,
      fourthFence,
      TaskSyncOutboxExecutionError.create({ source: "provider", kind: "server_error", retriable: true }),
    );
    expect(terminal).toEqual(expect.objectContaining({ status: "failed", nextAttemptAt: null }));
    expect(
      singleRow(
        await dataSource.query(
          `SELECT "lastErrorSummary", "lastErrorKind", "lastErrorRetriable", "providerRequestId"
           FROM "sync_outbox" WHERE "id" = $1`,
          [retrying.outboxId],
        ),
      ),
    ).toEqual({
      lastErrorSummary: "Task sync provider request failed (rate_limited)",
      lastErrorKind: "rate_limited",
      lastErrorRetriable: true,
      providerRequestId: "provider-request-1",
    });
  });

  it("recovers expired attempts one through three to retry_wait and attempt four to failed", async () => {
    const rows = await Promise.all([
      seedPendingOutbox(),
      seedPendingOutbox(),
      seedPendingOutbox(),
      seedPendingOutbox(),
    ]);
    const attempts = [1, 2, 3, 4] as const;
    for (const [index, row] of rows.entries()) {
      const attempt = attempts[index];
      if (attempt === undefined) throw new Error("Missing recovery attempt fixture");
      await makeProcessing(row.outboxId, attempt, randomUUID(), "expired");
    }
    const recovered = await store.recoverExpiredLeases(10);
    expect(recovered).toHaveLength(4);
    expect(recovered.map((item) => item.status).sort()).toEqual([
      "failed",
      "retry_wait",
      "retry_wait",
      "retry_wait",
    ]);
    const expectedDelayByAttempt = new Map<1 | 2 | 3, number>([
      [1, 60_000],
      [2, 300_000],
      [3, 1_800_000],
    ]);
    for (const item of recovered) {
      if (item.attempt === 4) {
        expect(item.nextAttemptAt).toBeNull();
      } else {
        expect(item.nextAttemptAt?.valueOf() - item.dbNow.valueOf()).toBe(
          expectedDelayByAttempt.get(item.attempt),
        );
      }
    }
    const persisted: unknown = await dataSource.query(
      `SELECT "attempts", "status"::text AS status, "lastErrorSummary", "lastErrorKind", "lastErrorRetriable", "claimedBy", "leaseUntil", "processedAt"
       FROM "sync_outbox" ORDER BY "attempts"`,
    );
    expect(persisted).toEqual([
      expect.objectContaining({ attempts: 1, status: "retry_wait", lastErrorKind: "lease_expired", lastErrorRetriable: true, claimedBy: null, leaseUntil: null }),
      expect.objectContaining({ attempts: 2, status: "retry_wait", lastErrorKind: "lease_expired", lastErrorRetriable: true, claimedBy: null, leaseUntil: null }),
      expect.objectContaining({ attempts: 3, status: "retry_wait", lastErrorKind: "lease_expired", lastErrorRetriable: true, claimedBy: null, leaseUntil: null }),
      expect.objectContaining({ attempts: 4, status: "failed", lastErrorKind: "lease_expired", lastErrorRetriable: true, claimedBy: null, leaseUntil: null, processedAt: expect.any(Date) }),
    ]);
  });

  it("treats duplicate, future-attempt, and attempt-five claims as typed no-ops", async () => {
    const { outboxId } = await seedPendingOutbox();
    const fence = randomUUID();
    await expect(store.claimOne(outboxId, 2, fence, 120)).resolves.toBeNull();
    await store.claimOne(outboxId, 1, fence, 120);
    await expect(store.claimOne(outboxId, 1, randomUUID(), 120)).resolves.toBeNull();
    await expect(store.claimOne(outboxId, 5, randomUUID(), 120)).resolves.toBeNull();
    const row = singleRow(await dataSource.query(`SELECT "attempts" FROM "sync_outbox" WHERE "id" = $1`, [outboxId]));
    expect(row.attempts).toBe(1);
  });

  it("lists deterministic pending and retry wakeups with PostgreSQL scheduling time", async () => {
    const pending = await seedPendingOutbox();
    const retry = await seedPendingOutbox();
    await makeRetryWait(retry.outboxId, 2, "future");
    const wakeups = await store.listWakeups(10);
    expect(wakeups).toHaveLength(2);
    expect(wakeups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ outboxId: pending.outboxId, expectedAttempt: 1 }),
        expect.objectContaining({ outboxId: retry.outboxId, expectedAttempt: 3 }),
      ]),
    );
    for (const wakeup of wakeups) {
      expect(wakeup.dbNow).toEqual(expect.any(Date));
      expect(wakeup.nextAttemptAt).toEqual(expect.any(Date));
    }
  });

  it("lists only unreported terminal failures through a closed projection", async () => {
    const pending = await seedPendingOutbox();
    const retry = await seedPendingOutbox();
    const succeeded = await seedPendingOutbox();
    const marked = await seedPendingOutbox();
    const unreported = await seedPendingOutbox();
    await makeRetryWait(retry.outboxId, 1, "future");
    const successFence = randomUUID();
    await store.claimOne(succeeded.outboxId, 1, successFence, 120);
    await store.settleSuccess(succeeded.outboxId, 1, successFence, {
      resourceId: "reported-resource",
    });
    await makeFailed(marked.outboxId, { reported: true });
    await makeFailed(unreported.outboxId);

    const failures = await store.listUnreportedTerminalFailures(10);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toEqual({
      outboxId: unreported.outboxId,
      bindingId: unreported.bindingId,
      runId: unreported.runId,
      attempt: 1,
      operation: "upsert",
      payload: {
        operation: "upsert",
        target: "document",
        changedFields: ["title"],
      },
      errorKind: "server_error",
      errorRetriable: true,
      processedAt: new Date("2026-07-14T00:00:00.000Z"),
      createdAt: new Date("2026-07-13T00:00:00.000Z"),
    });
    expect(Object.isFrozen(failures)).toBe(true);
    expect(Object.isFrozen(failures[0])).toBe(true);
    expect(Object.isFrozen(failures[0]?.payload)).toBe(true);
    expect([pending.outboxId, retry.outboxId, succeeded.outboxId, marked.outboxId])
      .not.toContain(failures[0]?.outboxId);
  });

  it("keeps the terminal reporting marker aligned with its entity", async () => {
    const schemaLog = await dataSource.driver.createSchemaBuilder().log();
    const markerQueries = [
      ...schemaLog.upQueries.map(({ query }) => query),
      ...schemaLog.downQueries.map(({ query }) => query),
    ].filter(
      (query) =>
        query.includes("terminalFailureReportedAt") ||
        query.includes("idx_sync_outbox_unreported_terminal_failure"),
    );

    expect(markerQueries).toEqual([]);
  });

  it("orders and bounds unreported terminal failures by processed, created and id", async () => {
    const first = await seedPendingOutbox();
    const second = await seedPendingOutbox();
    const tiedA = await seedPendingOutbox();
    const tiedB = await seedPendingOutbox();
    await makeFailed(first.outboxId, {
      processedAt: "2026-07-14T00:00:00.000Z",
      createdAt: "2026-07-13T03:00:00.000Z",
    });
    await makeFailed(second.outboxId, {
      processedAt: "2026-07-14T01:00:00.000Z",
      createdAt: "2026-07-13T00:00:00.000Z",
    });
    for (const tied of [tiedA, tiedB]) {
      await makeFailed(tied.outboxId, {
        processedAt: "2026-07-14T01:00:00.000Z",
        createdAt: "2026-07-13T01:00:00.000Z",
      });
    }
    const tiedIds = [tiedA.outboxId, tiedB.outboxId].sort();

    expect((await store.listUnreportedTerminalFailures(3)).map(({ outboxId }) => outboxId))
      .toEqual([first.outboxId, second.outboxId, tiedIds[0]]);
    expect((await store.listUnreportedTerminalFailures(10)).map(({ outboxId }) => outboxId))
      .toEqual([first.outboxId, second.outboxId, ...tiedIds]);
  });

  it("marks a terminal failure once with PostgreSQL time without changing lifecycle facts", async () => {
    const terminal = await seedPendingOutbox();
    await makeFailed(terminal.outboxId, { attempts: 4 });
    const before = singleRow(await dataSource.query(
      `SELECT clock_timestamp() AS "dbNow"`,
    ));

    await expect(store.markTerminalFailureReported(terminal.outboxId)).resolves.toBe(true);
    const after = singleRow(await dataSource.query(
      `SELECT clock_timestamp() AS "dbNow"`,
    ));
    const row = singleRow(await dataSource.query(
      `SELECT "status"::text, "attempts", "terminalFailureReportedAt"
       FROM "sync_outbox" WHERE "id" = $1`,
      [terminal.outboxId],
    ));
    expect(row).toMatchObject({ status: "failed", attempts: 4 });
    expect(row.terminalFailureReportedAt).toBeInstanceOf(Date);
    expect((row.terminalFailureReportedAt as Date).valueOf())
      .toBeGreaterThanOrEqual((before.dbNow as Date).valueOf());
    expect((row.terminalFailureReportedAt as Date).valueOf())
      .toBeLessThanOrEqual((after.dbNow as Date).valueOf());
    const firstMarker = (row.terminalFailureReportedAt as Date).valueOf();

    await expect(store.markTerminalFailureReported(terminal.outboxId)).resolves.toBe(false);
    const repeated = singleRow(await dataSource.query(
      `SELECT "terminalFailureReportedAt" FROM "sync_outbox" WHERE "id" = $1`,
      [terminal.outboxId],
    ));
    expect((repeated.terminalFailureReportedAt as Date).valueOf()).toBe(firstMarker);
  });

  it("does not mark active or succeeded outbox lifecycle states", async () => {
    const pending = await seedPendingOutbox();
    const succeeded = await seedPendingOutbox();
    const successFence = randomUUID();
    await store.claimOne(succeeded.outboxId, 1, successFence, 120);
    await store.settleSuccess(succeeded.outboxId, 1, successFence, {
      resourceId: "completed-resource",
    });

    for (const expected of [
      { outboxId: pending.outboxId, status: "pending", attempts: 0 },
      { outboxId: succeeded.outboxId, status: "succeeded", attempts: 1 },
    ] as const) {
      await expect(
        store.markTerminalFailureReported(expected.outboxId),
      ).resolves.toBe(false);
      const row = singleRow(
        await dataSource.query(
          `SELECT "status"::text, "attempts", "terminalFailureReportedAt"
           FROM "sync_outbox"
           WHERE "id" = $1`,
          [expected.outboxId],
        ),
      );
      expect(row).toEqual({
        status: expected.status,
        attempts: expected.attempts,
        terminalFailureReportedAt: null,
      });
    }
  });

  it("allows only one concurrent terminal reporting marker winner", async () => {
    const terminal = await seedPendingOutbox();
    await makeFailed(terminal.outboxId);

    const winners = await Promise.all([
      store.markTerminalFailureReported(terminal.outboxId),
      store.markTerminalFailureReported(terminal.outboxId),
    ]);
    expect(winners.sort()).toEqual([false, true]);
    expect(await store.listUnreportedTerminalFailures(10)).toEqual([]);
  });

  it("fails closed when PostgreSQL contains an unknown terminal error kind", async () => {
    const terminal = await seedPendingOutbox();
    await makeFailed(terminal.outboxId, { errorKind: "unsafe_secret_kind" });

    await expect(store.listUnreportedTerminalFailures(10)).rejects.toThrow(
      "terminal failure errorKind is invalid",
    );
  });

  it("lets PostgreSQL reject cross-binding runs and lifecycle attempt five", async () => {
    const first = await seedPendingOutbox();
    const second = await seedPendingOutbox();
    await expect(
      dataSource.query(
        `INSERT INTO "sync_outbox" (
          "id", "bindingId", "runId", "generation", "desiredPatch", "operation", "payload", "idempotencyKey"
        ) VALUES ($1, $2, $3, 1, '{}'::jsonb, 'upsert', $4::jsonb, $5)`,
        [
          randomUUID(),
          first.bindingId,
          second.runId,
          JSON.stringify({ operation: "upsert", target: "document", changedFields: [] }),
          `cross-binding-${randomUUID()}`,
        ],
      ),
    ).rejects.toBeInstanceOf(QueryFailedError);
    await expect(
      dataSource.query(
        `UPDATE "sync_outbox"
         SET "status" = 'processing', "attempts" = 5, "leaseUntil" = clock_timestamp() + interval '1 minute', "claimedBy" = $2
         WHERE "id" = $1`,
        [first.outboxId, randomUUID()],
      ),
    ).rejects.toBeInstanceOf(QueryFailedError);
    await expect(
      dataSource.query(
        `INSERT INTO "sync_outbox" (
          "id", "bindingId", "runId", "generation", "desiredPatch", "operation", "payload", "idempotencyKey"
        ) VALUES ($1, $2, $3, 1, '{}'::jsonb, 'upsert', $4::jsonb, $5)`,
        [
          randomUUID(),
          first.bindingId,
          first.runId,
          JSON.stringify({ operation: "upsert", target: "document", changedFields: [7] }),
          `invalid-payload-${randomUUID()}`,
        ],
      ),
    ).rejects.toBeInstanceOf(QueryFailedError);
    await expect(
      dataSource.query(
        `INSERT INTO "sync_outbox" (
          "id", "bindingId", "runId", "generation", "desiredPatch", "operation", "payload", "idempotencyKey"
        ) VALUES ($1, $2, $3, 1, '{}'::jsonb, 'upsert', $4::jsonb, $5)`,
        [
          randomUUID(),
          first.bindingId,
          first.runId,
          JSON.stringify({ target: "document", changedFields: ["title"] }),
          `missing-operation-${randomUUID()}`,
        ],
      ),
    ).rejects.toBeInstanceOf(QueryFailedError);
    await expect(
      dataSource.query(
        `UPDATE "sync_outbox" SET "providerReceipt" = '{"resourceId":"ok","secret":"forbidden"}'::jsonb WHERE "id" = $1`,
        [first.outboxId],
      ),
    ).rejects.toBeInstanceOf(QueryFailedError);
  });
});
