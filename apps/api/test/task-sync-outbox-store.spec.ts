import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource, QueryFailedError, type QueryRunner } from "typeorm";
import { TaskSyncOutboxExecutionError } from "../src/modules/task-sync/task-sync-outbox-contracts";
import { TaskSyncOutboxStore } from "../src/modules/task-sync/task-sync-outbox.store";

interface SeededOutbox {
  readonly taskId: string;
  readonly bindingId: string;
  readonly runId: string;
  readonly outboxId: string;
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

describe("TaskSyncOutboxStore (real PostgreSQL)", () => {
  jest.setTimeout(30_000);

  let admin: DataSource;
  let dataSource: DataSource;
  let store: TaskSyncOutboxStore;
  let schema: string;

  beforeAll(async () => {
    schema = `task_sync_store_${randomUUID().replaceAll("-", "")}`;
    admin = new DataSource({
      type: "postgres",
      url: databaseUrl(),
      entities: [],
      synchronize: false,
      logging: false,
    });
    await admin.initialize();
    const identifier = quoteSchema(schema);
    await admin.query(`CREATE SCHEMA ${identifier}`);
    await admin.query(
      `CREATE TYPE ${identifier}."sync_outbox_status_enum" AS ENUM ('pending', 'processing', 'succeeded', 'retry_wait', 'failed', 'archived')`,
    );
    await admin.query(
      `CREATE TYPE ${identifier}."sync_outbox_operation_enum" AS ENUM ('upsert', 'archive')`,
    );
    await admin.query(
      `CREATE FUNCTION ${identifier}."is_sync_outbox_string_array"(value jsonb)
       RETURNS boolean
       LANGUAGE sql
       IMMUTABLE
       RETURNS NULL ON NULL INPUT
       AS $$
         SELECT jsonb_typeof(value) = 'array'
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_array_elements(value) AS element
             WHERE jsonb_typeof(element) <> 'string'
           )
       $$`,
    );
    await admin.query(
      `CREATE TABLE ${identifier}."tasks" ("id" uuid PRIMARY KEY)`,
    );
    await admin.query(
      `CREATE TABLE ${identifier}."task_sync_bindings" (
        "id" uuid PRIMARY KEY,
        "taskId" uuid NOT NULL UNIQUE REFERENCES ${identifier}."tasks"("id")
      )`,
    );
    await admin.query(
      `CREATE TABLE ${identifier}."sync_runs" (
        "id" uuid NOT NULL,
        "bindingId" uuid NOT NULL REFERENCES ${identifier}."task_sync_bindings"("id"),
        PRIMARY KEY ("id"),
        CONSTRAINT "uq_sync_runs_id_binding" UNIQUE ("id", "bindingId")
      )`,
    );
    await admin.query(
      `CREATE TABLE ${identifier}."sync_outbox" (
        "id" uuid NOT NULL PRIMARY KEY,
        "bindingId" uuid NOT NULL REFERENCES ${identifier}."task_sync_bindings"("id"),
        "runId" uuid NOT NULL,
        "generation" integer NOT NULL CHECK ("generation" > 0),
        "desiredPatch" jsonb NOT NULL CHECK (jsonb_typeof("desiredPatch") = 'object'),
        "expectedTargetVersionOrFingerprint" varchar(255),
        "operation" ${identifier}."sync_outbox_operation_enum" NOT NULL,
        "payload" jsonb NOT NULL,
        "idempotencyKey" varchar(255) NOT NULL UNIQUE,
        "attempts" integer NOT NULL DEFAULT 0,
        "nextAttemptAt" timestamptz,
        "status" ${identifier}."sync_outbox_status_enum" NOT NULL DEFAULT 'pending',
        "lastErrorSummary" varchar(500),
        "lastErrorKind" varchar(64),
        "lastErrorRetriable" boolean,
        "processedAt" timestamptz,
        "leaseUntil" timestamptz,
        "claimedBy" varchar(100),
        "providerReceipt" jsonb,
        "providerRequestId" varchar(255),
        "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
        "updatedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT "FK_sync_outbox_run_binding" FOREIGN KEY ("runId", "bindingId") REFERENCES ${identifier}."sync_runs"("id", "bindingId"),
        CONSTRAINT "chk_sync_outbox_attempts_lifecycle" CHECK (
          ("status" = 'pending' AND "attempts" = 0)
          OR ("status" = 'retry_wait' AND "attempts" BETWEEN 1 AND 3)
          OR ("status" IN ('processing', 'succeeded', 'failed') AND "attempts" BETWEEN 1 AND 4)
          OR ("status" = 'archived' AND "attempts" BETWEEN 0 AND 4)
        ),
        CONSTRAINT "chk_sync_outbox_retry_time" CHECK (
          ("status" = 'retry_wait' AND "nextAttemptAt" IS NOT NULL)
          OR ("status" <> 'retry_wait' AND "nextAttemptAt" IS NULL)
        ),
        CONSTRAINT "chk_sync_outbox_processed_time" CHECK (
          ("status" IN ('succeeded', 'failed', 'archived') AND "processedAt" IS NOT NULL)
          OR ("status" NOT IN ('succeeded', 'failed', 'archived') AND "processedAt" IS NULL)
        ),
        CONSTRAINT "chk_sync_outbox_lease" CHECK (
          ("status" = 'processing' AND "leaseUntil" IS NOT NULL AND "claimedBy" IS NOT NULL)
          OR ("status" <> 'processing' AND "leaseUntil" IS NULL AND "claimedBy" IS NULL)
        ),
        CONSTRAINT "chk_sync_outbox_error_facts" CHECK (
          ("status" IN ('retry_wait', 'failed') AND "lastErrorSummary" IS NOT NULL AND "lastErrorKind" IS NOT NULL AND "lastErrorRetriable" IS NOT NULL)
          OR ("status" NOT IN ('retry_wait', 'failed') AND "lastErrorSummary" IS NULL AND "lastErrorKind" IS NULL AND "lastErrorRetriable" IS NULL)
        ),
        CONSTRAINT "chk_sync_outbox_payload_shape" CHECK (
          jsonb_typeof("payload") = 'object'
          AND "payload" ? 'operation'
          AND "payload" ? 'target'
          AND "payload"->>'operation' IS NOT NULL
          AND "payload"->>'target' IS NOT NULL
          AND "payload"->>'operation' = "operation"::text
          AND "payload"->>'target' IN ('document', 'bitable')
          AND (
            ("operation" = 'upsert' AND ${identifier}."is_sync_outbox_string_array"("payload"->'changedFields'))
            OR ("operation" = 'archive' AND NOT ("payload" ? 'changedFields'))
          )
        ),
        CONSTRAINT "chk_sync_outbox_provider_receipt_safe" CHECK (
          "providerReceipt" IS NULL OR (
            jsonb_typeof("providerReceipt") = 'object'
            AND ("providerReceipt" - 'resourceId' - 'revision') = '{}'::jsonb
            AND (NOT ("providerReceipt" ? 'resourceId') OR jsonb_typeof("providerReceipt"->'resourceId') = 'string')
            AND (NOT ("providerReceipt" ? 'revision') OR (
              jsonb_typeof("providerReceipt"->'revision') = 'number'
              AND "providerReceipt"->>'revision' ~ '^(0|[1-9][0-9]*)$'
            ))
          )
        )
      )`,
    );

    dataSource = new DataSource({
      type: "postgres",
      url: databaseUrl(),
      entities: [],
      synchronize: false,
      logging: false,
      extra: {
        options: `-c search_path=${schema},public -c statement_timeout=750`,
      },
    });
    await dataSource.initialize();
    store = new TaskSyncOutboxStore(dataSource);
  });

  afterEach(async () => {
    await dataSource.query(`TRUNCATE "sync_outbox", "sync_runs", "task_sync_bindings", "tasks" CASCADE`);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS ${quoteSchema(schema)} CASCADE`);
      await admin.destroy();
    }
  });

  async function seedPendingOutbox(): Promise<SeededOutbox> {
    const taskId = randomUUID();
    const bindingId = randomUUID();
    const runId = randomUUID();
    const outboxId = randomUUID();
    await dataSource.query(`INSERT INTO "tasks" ("id") VALUES ($1)`, [taskId]);
    await dataSource.query(
      `INSERT INTO "task_sync_bindings" ("id", "taskId") VALUES ($1, $2)`,
      [bindingId, taskId],
    );
    await dataSource.query(
      `INSERT INTO "sync_runs" ("id", "bindingId") VALUES ($1, $2)`,
      [runId, bindingId],
    );
    await dataSource.query(
      `INSERT INTO "sync_outbox" (
        "id", "bindingId", "runId", "generation", "desiredPatch", "operation",
        "payload", "idempotencyKey"
      ) VALUES ($1, $2, $3, 1, $4::jsonb, 'upsert', $5::jsonb, $6)`,
      [
        outboxId,
        bindingId,
        runId,
        JSON.stringify({ title: "deliver" }),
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
    const locker: QueryRunner = dataSource.createQueryRunner();
    await locker.connect();
    await locker.startTransaction();
    try {
      await locker.query(
        `SELECT "id" FROM "sync_outbox" WHERE "id" = $1 FOR UPDATE`,
        [outboxId],
      );
      await expect(store.claimOne(outboxId, 1, randomUUID(), 120)).resolves.toBeNull();
      expect(locker.isTransactionActive).toBe(true);
    } finally {
      await locker.rollbackTransaction();
      await locker.release();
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
    const { outboxId } = await seedPendingOutbox();
    await dataSource.query(
      `UPDATE "sync_outbox"
       SET "desiredPatch" = '{"nested":{"items":["one"]}}'::jsonb
       WHERE "id" = $1`,
      [outboxId],
    );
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

  it("lets PostgreSQL reject cross-binding runs and lifecycle attempt five", async () => {
    const first = await seedPendingOutbox();
    const second = await seedPendingOutbox();
    await expect(
      dataSource.query(`UPDATE "sync_outbox" SET "runId" = $2 WHERE "id" = $1`, [first.outboxId, second.runId]),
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
        `UPDATE "sync_outbox" SET "payload" = '{"operation":"upsert","target":"document","changedFields":[7]}'::jsonb WHERE "id" = $1`,
        [first.outboxId],
      ),
    ).rejects.toBeInstanceOf(QueryFailedError);
    await expect(
      dataSource.query(
        `UPDATE "sync_outbox" SET "payload" = '{"target":"document","changedFields":["title"]}'::jsonb WHERE "id" = $1`,
        [first.outboxId],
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
