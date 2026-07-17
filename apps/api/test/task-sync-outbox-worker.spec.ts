import "reflect-metadata";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getQueueToken } from "@nestjs/bullmq";
import { Test, type TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Queue, Worker } from "bullmq";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "../src/entities";
import { resolveTaskSyncWorkerConfig } from "../src/config/external-integrations";
import {
  TASK_SYNC_OUTBOX_EXECUTION_PORT,
  TASK_SYNC_OUTBOX_JOB_NAME,
  TaskSyncOutboxExecutionError,
  type TaskSyncOutboxExecutionClaim,
  type TaskSyncOutboxExecutionPort,
  type TaskSyncOutboxExecutionResult,
} from "../src/modules/task-sync/task-sync-outbox-contracts";
import {
  TASK_SYNC_OUTBOX_QUEUE_NAME,
  TaskSyncOutboxQueue,
} from "../src/modules/task-sync/task-sync-outbox.queue";
import { TaskSyncOutboxRecoveryService } from "../src/modules/task-sync/task-sync-outbox-recovery.service";
import { TaskSyncOutboxStore } from "../src/modules/task-sync/task-sync-outbox.store";
import { TaskSyncWorkerModule } from "../src/modules/task-sync/task-sync-worker.module";
import { TaskSyncOutboxWorker } from "../src/modules/task-sync/task-sync.worker";
import { taskSyncOutboxJobId } from "../src/modules/task-sync/task-sync-outbox-policy";
import { TaskSyncModule } from "../src/modules/task-sync/task-sync.module";
import {
  TASK_SYNC_TERMINAL_FAILURE_SINK,
  type TaskSyncTerminalFailureSink,
} from "../src/modules/task-sync/task-sync-terminal-failure.sink";
import {
  TASK_SYNC_SUCCESS_SINK,
  type TaskSyncSuccessSink,
} from "../src/modules/task-sync/task-sync-success.sink";
import { seedInitialTaskSyncCandidateRun } from "../test-support/task-sync-reconciliation-fixture";

interface SeededOutbox {
  readonly outboxId: string;
  readonly bindingId: string;
  readonly runId: string;
}

interface WorkerContext {
  readonly module: TestingModule;
  readonly queue: Queue;
  readonly outboxQueue: TaskSyncOutboxQueue;
  readonly recovery: TaskSyncOutboxRecoveryService;
  readonly terminalFailures: RecordingTerminalFailureSink;
  readonly successes: RecordingSuccessSink;
}

class RecordingTerminalFailureSink implements TaskSyncTerminalFailureSink {
  readonly reported: string[] = [];
  reconciliationCalls = 0;

  async reportTerminalFailure(outboxId: string): Promise<void> {
    this.reported.push(outboxId);
  }

  async reconcileMissedTerminalFailures(): Promise<number> {
    this.reconciliationCalls += 1;
    return 0;
  }
}

class RecordingSuccessSink implements TaskSyncSuccessSink {
  readonly reported: string[] = [];
  readonly observedStatuses: unknown[] = [];
  reconciliationCalls = 0;

  constructor(private readonly observer?: (outboxId: string) => Promise<unknown>) {}

  async reportSuccessfulSettlement(outboxId: string): Promise<void> {
    if (this.observer) this.observedStatuses.push(await this.observer(outboxId));
    this.reported.push(outboxId);
  }

  async reconcileMissedSuccessfulRuns(): Promise<number> {
    this.reconciliationCalls += 1;
    return 0;
  }
}

class NonRetriableExecutor implements TaskSyncOutboxExecutionPort {
  execute(): Promise<never> {
    throw TaskSyncOutboxExecutionError.create({
      source: "provider",
      kind: "forbidden",
      retriable: false,
    });
  }
}

interface WorkerTiming {
  readonly leaseSeconds?: number;
  readonly executionTimeoutSeconds?: number;
  readonly recoveryBatchSize?: number;
}

interface ProviderResult {
  readonly receipt: {
    readonly resourceId: string;
    readonly revision: number;
  };
  readonly providerRequestId: string;
}

function envValue(name: string): string {
  const ambient = process.env[name]?.trim();
  if (ambient) return ambient;
  const raw = readFileSync(resolve(__dirname, "../../../.env"), "utf8");
  const line = raw
    .split(/\r?\n/u)
    .find((candidate) => candidate.trimStart().startsWith(`${name}=`));
  if (!line) throw new Error(`${name} is required for the real worker suite`);
  return line.slice(line.indexOf("=") + 1).trim().replace(/^(['"])(.*)\1$/u, "$2");
}

function quoteDatabase(database: string): string {
  if (!/^task_sync_worker_[0-9a-f]+$/u.test(database)) {
    throw new Error("Unsafe worker test database name");
  }
  return `"${database}"`;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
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

async function waitFor(
  predicate: () => Promise<boolean>,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!(await predicate())) {
    if (performance.now() >= deadline) throw new Error("Timed out waiting for worker state");
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 20));
  }
}

async function within<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Operation exceeded its test deadline")), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

class SocketExecutor implements TaskSyncOutboxExecutionPort {
  constructor(private readonly endpoint: URL) {}

  async execute(
    claim: TaskSyncOutboxExecutionClaim,
    signal: AbortSignal,
  ): Promise<TaskSyncOutboxExecutionResult> {
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        outboxId: claim.outboxId,
        idempotencyKey: claim.idempotencyKey,
        expectedAttempt: claim.expectedAttempt,
      }),
      signal,
    });
    if (!response.ok) {
      throw TaskSyncOutboxExecutionError.create({
        source: "provider",
        kind: "server_error",
        retriable: true,
      });
    }
    const payload: unknown = await response.json();
    if (!isRecord(payload) || !isRecord(payload.receipt)) {
      throw new Error("Local socket response is invalid");
    }
    const resourceId = payload.receipt.resourceId;
    const revision = payload.receipt.revision;
    const providerRequestId = payload.providerRequestId;
    if (
      typeof resourceId !== "string" ||
      typeof revision !== "number" ||
      !Number.isSafeInteger(revision) ||
      (providerRequestId !== undefined && typeof providerRequestId !== "string")
    ) {
      throw new Error("Local socket response fields are invalid");
    }
    return {
      receipt: { resourceId, revision },
      ...(providerRequestId === undefined ? {} : { providerRequestId }),
    };
  }
}

class ResolveSynchronouslyOnAbortExecutor
  implements TaskSyncOutboxExecutionPort
{
  execute(
    _claim: TaskSyncOutboxExecutionClaim,
    signal: AbortSignal,
  ): Promise<TaskSyncOutboxExecutionResult> {
    return new Promise((resolveResult) => {
      const resolveOnAbort = (): void => {
        resolveResult({
          receipt: {
            resourceId: "deadline-race-must-not-persist",
            revision: 1,
          },
          providerRequestId: "deadline-race-request",
        });
      };
      if (signal.aborted) resolveOnAbort();
      else signal.addEventListener("abort", resolveOnAbort, { once: true });
    });
  }
}

describe("TaskSync durable Outbox worker (real PostgreSQL, Redis and HTTP)", () => {
  // G39：本套件用真实 PostgreSQL + 真实 Redis + 真实 BullMQ Worker/Queue，
  // 单独隔离跑（18 用例）实测 49.2s，相对当时 120s 上限已有约 2.4 倍余量；
  // 但 2026-07-15/16 两晚全量门禁在多 Jest worker 并发跑全部 ~1700+ 用例、
  // 争抢真实 PostgreSQL 连接与 Redis 连接时，各出现过一次 ioredis/BullMQ
  // teardown 抖动。逐行核对本文件 `afterEach`/`afterAll`（第 319-353 行）：
  // 关闭顺序已是 `await contexts.pop()?.module.close()`（逐个真等）→
  // `cleanup.obliterate()`→`cleanup.close()`（真等 BullMQ Queue 清空）→
  // `httpServer.close()` 回调转 Promise 真等 → `setup.destroy()` 真等 →
  // 终止残留后端连接 → `DROP DATABASE` → `admin.destroy()` 真等，未发现
  // 固定 sleep 或缺 await 的 teardown 环节。判断为并发负载下的真实资源竞争
  // 抖动而非本文件可修的 teardown 时序 bug，故按任务卡允许的方向把安全
  // 余量从 120s 提高到 180s（相对隔离基线 49.2s 提升到约 3.7 倍余量），
  // 不改变任何断言语义。
  jest.setTimeout(180_000);

  const baseDatabaseUrl = envValue("DATABASE_URL");
  const redisUrl = envValue("REDIS_URL");
  const bullPrefix = `task-sync-worker-${randomUUID()}`;
  let admin: DataSource;
  let setup: DataSource;
  let database: string;
  let testDatabaseUrl: string;
  let httpServer: Server;
  let endpoint: URL;
  let socketCalls: readonly Readonly<Record<string, unknown>>[] = [];
  const retriableOutboxes = new Set<string>();
  const slowOutboxes = new Set<string>();
  const heldOutboxes = new Set<string>();
  const heldResponses = new Map<string, () => void>();
  const providerResults = new Map<string, ProviderResult>();
  let providerSideEffects = 0;
  const contexts: WorkerContext[] = [];

  beforeAll(async () => {
    database = `task_sync_worker_${randomUUID().replaceAll("-", "")}`;
    admin = new DataSource({
      type: "postgres",
      url: baseDatabaseUrl,
      entities: [],
      synchronize: false,
      logging: false,
    });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${quoteDatabase(database)}`);
    testDatabaseUrl = databaseUrlFor(baseDatabaseUrl, database);
    setup = new DataSource({
      type: "postgres",
      url: testDatabaseUrl,
      entities: [...ALL_ENTITIES],
      migrations: [resolve(__dirname, "../src/migrations/*.{ts,js}")],
      migrationsTableName: "typeorm_migrations",
      synchronize: false,
      logging: false,
    });
    await setup.initialize();
    const migrations = await setup.runMigrations({ transaction: "each" });
    if (!migrations.some((migration) => migration.name === "HardenSyncOutboxWorker1783310000000")) {
      throw new Error("Worker suite did not execute the complete migration chain");
    }

    httpServer = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!isRecord(body)) {
          response.writeHead(400).end();
          return;
        }
        socketCalls = Object.freeze([...socketCalls, body]);
        if (typeof body.outboxId === "string" && retriableOutboxes.has(body.outboxId)) {
          response.writeHead(503, { "content-type": "application/json" });
          response.end('{"error":"synthetic local provider outage"}');
          return;
        }
        if (typeof body.outboxId === "string" && slowOutboxes.has(body.outboxId)) {
          return;
        }
        if (typeof body.idempotencyKey !== "string") {
          response.writeHead(400).end();
          return;
        }
        let providerResult = providerResults.get(body.idempotencyKey);
        if (!providerResult) {
          providerSideEffects += 1;
          providerResult = Object.freeze({
            receipt: Object.freeze({
              resourceId: `resource-${String(body.outboxId)}`,
              revision: 1,
            }),
            providerRequestId: `request-${providerSideEffects}`,
          });
          providerResults.set(body.idempotencyKey, providerResult);
        }
        const release = (): void => {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify(providerResult));
        };
        if (typeof body.outboxId === "string" && heldOutboxes.has(body.outboxId)) {
          heldResponses.set(body.outboxId, release);
          return;
        }
        release();
      });
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      httpServer.once("error", rejectListen);
      httpServer.listen(0, "127.0.0.1", () => resolveListen());
    });
    const address = httpServer.address();
    if (!address || typeof address === "string") throw new Error("HTTP server has no TCP address");
    endpoint = new URL(`http://127.0.0.1:${address.port}/execute`);
  });

  afterEach(async () => {
    while (contexts.length > 0) await contexts.pop()?.module.close();
    const cleanup = new Queue(TASK_SYNC_OUTBOX_QUEUE_NAME, {
      connection: { url: redisUrl },
      prefix: bullPrefix,
    });
    await cleanup.obliterate({ force: true });
    await cleanup.close();
    socketCalls = [];
    retriableOutboxes.clear();
    slowOutboxes.clear();
    for (const release of heldResponses.values()) release();
    heldResponses.clear();
    heldOutboxes.clear();
    providerResults.clear();
    providerSideEffects = 0;
    await setup.query(
      `TRUNCATE "sync_outbox", "sync_runs", "task_sync_bindings", "tasks", "task_types", "members" CASCADE`,
    );
  });

  afterAll(async () => {
    await new Promise<void>((resolveClose, rejectClose) =>
      httpServer.close((error) => (error ? rejectClose(error) : resolveClose())),
    );
    if (setup?.isInitialized) await setup.destroy();
    if (admin?.isInitialized) {
      await admin.query(
        `SELECT pg_terminate_backend("pid") FROM "pg_stat_activity" WHERE "datname" = $1 AND "pid" <> pg_backend_pid()`,
        [database],
      );
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabase(database)}`);
      await admin.destroy();
    }
  });

  async function createWorkerContext(
    executor: TaskSyncOutboxExecutionPort = new SocketExecutor(endpoint),
    timing: WorkerTiming = {},
    successes = new RecordingSuccessSink(),
  ): Promise<WorkerContext> {
    const config = resolveTaskSyncWorkerConfig({
      REDIS_URL: redisUrl,
      TASK_SYNC_RETRY_SECONDS: "60,300,1800",
      TASK_SYNC_OUTBOX_LEASE_SECONDS: String(timing.leaseSeconds ?? 120),
      TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS: String(
        timing.executionTimeoutSeconds ?? 90,
      ),
      TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS: "300",
      TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE: String(
        timing.recoveryBatchSize ?? 100,
      ),
    });
    const terminalFailures = new RecordingTerminalFailureSink();
    const module = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: "postgres",
          url: testDatabaseUrl,
          entities: [...ALL_ENTITIES],
          synchronize: false,
          logging: false,
        }),
        TaskSyncWorkerModule.register({
          config,
          bullPrefix,
          imports: [],
          executorProvider: {
            provide: TASK_SYNC_OUTBOX_EXECUTION_PORT,
            useValue: executor,
          },
          terminalFailureSinkProvider: {
            provide: TASK_SYNC_TERMINAL_FAILURE_SINK,
            useValue: terminalFailures,
          },
          successSinkProvider: {
            provide: TASK_SYNC_SUCCESS_SINK,
            useValue: successes,
          },
        }),
      ],
    }).compile();
    await module.init();
    const context = {
      module,
      queue: module.get<Queue>(getQueueToken(TASK_SYNC_OUTBOX_QUEUE_NAME)),
      outboxQueue: module.get(TaskSyncOutboxQueue),
      recovery: module.get(TaskSyncOutboxRecoveryService),
      terminalFailures,
      successes,
    };
    contexts.push(context);
    return context;
  }

  async function seedPendingOutbox(): Promise<SeededOutbox> {
    const memberId = randomUUID();
    const taskTypeId = randomUUID();
    const taskId = randomUUID();
    const bindingId = randomUUID();
    const runId = randomUUID();
    const outboxId = randomUUID();
    const digits = taskId.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
    await setup.query(
      `INSERT INTO "members" ("id", "name", "studentId", "grade", "phone", "department", "baseRole", "authProvider")
       VALUES ($1, 'Worker Member', $2, '2026', $3, 'photo', 'staff', 'feishu_oauth')`,
      [memberId, `student-${memberId}`, `1${digits}`],
    );
    await setup.query(
      `INSERT INTO "task_types" ("id", "code", "displayName", "deliveryReviewMode")
       VALUES ($1, $2, 'Worker Type', 'department_head_only')`,
      [taskTypeId, `worker-${taskTypeId}`],
    );
    await setup.query(
      `INSERT INTO "tasks" (
         "id", "taskNo", "title", "taskTypeId", "shootStartAt", "shootLocation",
         "deliverableType", "deliverableDeadline", "priority", "sourceChannel", "createdByMemberId"
       ) VALUES ($1, $2, 'Worker Task', $3, clock_timestamp(), 'test', 'document', clock_timestamp() + interval '1 day', 'medium', 'web_manual', $4)`,
      [taskId, `TASK-${taskId}`, taskTypeId, memberId],
    );
    await setup.query(
      `INSERT INTO "task_sync_bindings" ("id", "taskId") VALUES ($1, $2)`,
      [bindingId, taskId],
    );
    await seedInitialTaskSyncCandidateRun(setup, { bindingId, runId });
    await setup.query(
      `INSERT INTO "sync_outbox" (
         "id", "bindingId", "runId", "generation", "desiredPatch", "operation", "payload", "idempotencyKey"
       ) VALUES ($1, $2, $3, 1, '{"title":"deliver"}'::jsonb, 'upsert',
         '{"operation":"upsert","target":"document","changedFields":["title"]}'::jsonb, $4)`,
      [outboxId, bindingId, runId, `outbox-${outboxId}`],
    );
    return { outboxId, bindingId, runId };
  }

  async function seedExpiredProcessingBacklog(
    total: number,
  ): Promise<readonly string[]> {
    if (!Number.isSafeInteger(total) || total < 1) {
      throw new Error("Expired backlog total must be a positive integer");
    }
    const seeded = await seedPendingOutbox();
    await makeProcessing(seeded.outboxId, 1, randomUUID(), "expired");
    if (total === 1) return [seeded.outboxId];
    const rows: unknown = await setup.query(
      `INSERT INTO "sync_outbox" (
         "bindingId", "runId", "generation", "desiredPatch", "operation",
         "payload", "idempotencyKey", "status", "attempts", "leaseUntil", "claimedBy"
       )
       SELECT
         $1::uuid,
         $2::uuid,
         1,
         '{"title":"bulk recovery"}'::jsonb,
         'upsert'::"sync_outbox_operation_enum",
         '{"operation":"upsert","target":"document","changedFields":["title"]}'::jsonb,
         $3 || "series"."value"::text,
         'processing'::"sync_outbox_status_enum",
         1,
         clock_timestamp() - interval '1 second',
         gen_random_uuid()::text
       FROM generate_series(1, $4::integer) AS "series"("value")
       RETURNING "id"`,
      [
        seeded.bindingId,
        seeded.runId,
        `bulk-cap-${seeded.outboxId}-`,
        total - 1,
      ],
    );
    if (!Array.isArray(rows) || rows.length !== total - 1) {
      throw new Error("Failed to seed the complete expired backlog");
    }
    return Object.freeze([
      seeded.outboxId,
      ...rows.map((row) => {
        if (!isRecord(row) || typeof row.id !== "string") {
          throw new Error("Expired backlog row did not return an ID");
        }
        return row.id;
      }),
    ]);
  }

  async function makeRetryWait(
    outboxId: string,
    attempts: 1 | 2,
    interval: string,
  ): Promise<void> {
    await setup.query(
      `UPDATE "sync_outbox"
       SET "status" = 'retry_wait',
           "attempts" = $2,
           "nextAttemptAt" = clock_timestamp() + $3::interval,
           "lastErrorSummary" = 'safe prior failure',
           "lastErrorKind" = 'server_error',
           "lastErrorRetriable" = true,
           "processedAt" = NULL,
           "leaseUntil" = NULL,
           "claimedBy" = NULL
       WHERE "id" = $1`,
      [outboxId, attempts, interval],
    );
  }

  async function makeProcessing(
    outboxId: string,
    attempts: 1 | 2 | 3 | 4,
    fencingToken: string,
    lease: "active" | "expired",
  ): Promise<void> {
    await setup.query(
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

  async function databaseClock(): Promise<Date> {
    const row = singleRow(await setup.query(`SELECT clock_timestamp() AS "dbNow"`));
    if (!(row.dbNow instanceof Date)) throw new Error("PostgreSQL clock was not a Date");
    return row.dbNow;
  }

  function nextWorkerFailure(context: WorkerContext): Promise<Error> {
    const worker = context.module.get(TaskSyncOutboxWorker).worker;
    return new Promise<Error>((resolveFailure) => {
      worker.once("failed", (_job, error) => resolveFailure(error));
    });
  }

  function spawnCrashWorker(): ChildProcess {
    return spawn(
      process.execPath,
      [
        "-r",
        "ts-node/register",
        resolve(__dirname, "../test-support/task-sync-crash-worker.ts"),
      ],
      {
        cwd: resolve(__dirname, ".."),
        env: {
          ...process.env,
          NODE_ENV: "test",
          REDIS_URL: redisUrl,
          TASK_SYNC_CRASH_DATABASE_URL: testDatabaseUrl,
          TASK_SYNC_CRASH_BULL_PREFIX: bullPrefix,
          TASK_SYNC_CRASH_ENDPOINT: endpoint.toString(),
        },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      },
    );
  }

  function waitForChildEvent(
    child: ChildProcess,
    event: string,
  ): Promise<Readonly<Record<string, unknown>>> {
    return within(
      new Promise((resolveMessage, rejectMessage) => {
        const onExit = (code: number | null): void => {
          rejectMessage(new Error(`Crash worker exited before ${event} (code=${String(code)})`));
        };
        child.once("exit", onExit);
        child.on("message", (message: unknown) => {
          if (!isRecord(message) || message.event !== event) return;
          child.off("exit", onExit);
          resolveMessage(message);
        });
      }),
      30_000,
    );
  }

  async function closeContext(context: WorkerContext): Promise<void> {
    const index = contexts.indexOf(context);
    if (index >= 0) contexts.splice(index, 1);
    await context.module.close();
  }

  it("moves a pending Outbox through Redis, WorkerHost, HTTP and fenced settlement", async () => {
    const context = await createWorkerContext();
    const seeded = await seedPendingOutbox();

    await context.recovery.runOnce();

    await waitFor(async () => {
      const row = singleRow(
        await setup.query(`SELECT "status", "attempts" FROM "sync_outbox" WHERE "id" = $1`, [seeded.outboxId]),
      );
      return row.status === "succeeded" && row.attempts === 1;
    });
    const row = singleRow(
      await setup.query(
        `SELECT "status", "attempts", "providerReceipt", "providerRequestId", "claimedBy", "leaseUntil"
         FROM "sync_outbox" WHERE "id" = $1`,
        [seeded.outboxId],
      ),
    );
    expect(row).toMatchObject({
      status: "succeeded",
      attempts: 1,
      providerRequestId: "request-1",
      claimedBy: null,
      leaseUntil: null,
    });
    expect(row.providerReceipt).toEqual({
      resourceId: `resource-${seeded.outboxId}`,
      revision: 1,
    });
    expect(socketCalls).toEqual([
      {
        outboxId: seeded.outboxId,
        idempotencyKey: `outbox-${seeded.outboxId}`,
        expectedAttempt: 1,
      },
    ]);
  });

  it("notifies the success sink only after the fenced success is durably settled", async () => {
    const successes = new RecordingSuccessSink(async (outboxId) =>
      singleRow(
        await setup.query(
          `SELECT "status"::text FROM "sync_outbox" WHERE "id"=$1`,
          [outboxId],
        ),
      ).status,
    );
    const context = await createWorkerContext(
      new SocketExecutor(endpoint),
      {},
      successes,
    );
    const seeded = await seedPendingOutbox();

    await context.recovery.runOnce();
    await waitFor(async () => successes.reported.length === 1);

    expect(successes.reported).toEqual([seeded.outboxId]);
    expect(successes.observedStatuses).toEqual(["succeeded"]);
    expect(successes.reconciliationCalls).toBe(2);
    expect(
      singleRow(
        await setup.query(
          `SELECT "status"::text,"claimedBy","leaseUntil" FROM "sync_outbox" WHERE "id"=$1`,
          [seeded.outboxId],
        ),
      ),
    ).toEqual({ status: "succeeded", claimedBy: null, leaseUntil: null });
  });

  it("does not notify the success sink when a stale fencing owner loses settlement", async () => {
    const successes = new RecordingSuccessSink();
    const context = await createWorkerContext(
      new SocketExecutor(endpoint),
      {},
      successes,
    );
    const seeded = await seedPendingOutbox();
    heldOutboxes.add(seeded.outboxId);

    await context.recovery.runOnce();
    await waitFor(async () => heldResponses.has(seeded.outboxId));
    const replacementFence = randomUUID();
    await setup.query(
      `UPDATE "sync_outbox" SET "claimedBy"=$2 WHERE "id"=$1`,
      [seeded.outboxId, replacementFence],
    );
    heldResponses.get(seeded.outboxId)?.();
    heldResponses.delete(seeded.outboxId);
    await waitFor(
      async () =>
        (await context.queue.getJob(taskSyncOutboxJobId(seeded.outboxId, 1))) ===
        undefined,
    );

    expect(successes.reported).toEqual([]);
    expect(
      singleRow(
        await setup.query(
          `SELECT "status"::text,"attempts","claimedBy" FROM "sync_outbox" WHERE "id"=$1`,
          [seeded.outboxId],
        ),
      ),
    ).toEqual({ status: "processing", attempts: 1, claimedBy: replacementFence });
  });

  it("owns only the Outbox store and explicit Redis config without the TaskSync module chain", async () => {
    const config = resolveTaskSyncWorkerConfig({
      REDIS_URL: redisUrl,
      TASK_SYNC_RETRY_SECONDS: "60,300,1800",
      TASK_SYNC_OUTBOX_LEASE_SECONDS: "120",
      TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS: "90",
      TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS: "300",
      TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE: "100",
    });
    const registered = TaskSyncWorkerModule.register({
      config,
      bullPrefix,
      imports: [],
      executorProvider: {
        provide: TASK_SYNC_OUTBOX_EXECUTION_PORT,
        useValue: new SocketExecutor(endpoint),
      },
      terminalFailureSinkProvider: {
        provide: TASK_SYNC_TERMINAL_FAILURE_SINK,
        useValue: new RecordingTerminalFailureSink(),
      },
      successSinkProvider: {
        provide: TASK_SYNC_SUCCESS_SINK,
        useValue: new RecordingSuccessSink(),
      },
    });
    expect(registered.imports ?? []).not.toContain(TaskSyncModule);
    expect(registered.providers ?? []).toContain(TaskSyncOutboxStore);

    const originalRedisUrl = process.env.REDIS_URL;
    process.env.REDIS_URL = "redis://127.0.0.1:1/15";
    try {
      const context = await createWorkerContext();
      const seeded = await seedPendingOutbox();
      await context.recovery.runOnce();
      await waitFor(async () => {
        const row = singleRow(
          await setup.query(
            `SELECT "status" FROM "sync_outbox" WHERE "id" = $1`,
            [seeded.outboxId],
          ),
        );
        return row.status === "succeeded";
      });
      expect(socketCalls).toHaveLength(1);
    } finally {
      if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = originalRedisUrl;
    }
  });

  it("delivers duplicate transport jobs to two real workers while PostgreSQL claims and executes once", async () => {
    const first = await createWorkerContext();
    const second = await createWorkerContext();
    const firstWorker = first.module.get(TaskSyncOutboxWorker).worker;
    const secondWorker = second.module.get(TaskSyncOutboxWorker).worker;
    expect(firstWorker).not.toBe(secondWorker);
    await Promise.all([firstWorker.waitUntilReady(), secondWorker.waitUntilReady()]);
    const seeded = await seedPendingOutbox();
    heldOutboxes.add(seeded.outboxId);
    const activeDeliveries: Array<{
      readonly worker: "first" | "second";
      readonly jobId: string;
    }> = [];
    firstWorker.on("active", (job) =>
      activeDeliveries.push({ worker: "first", jobId: job.id ?? "" }),
    );
    secondWorker.on("active", (job) =>
      activeDeliveries.push({ worker: "second", jobId: job.id ?? "" }),
    );
    // Production always uses the stable attempt ID. These two test-only IDs
    // deliberately model duplicate transport delivery so Bull cannot suppress
    // the second job before PostgreSQL's claim predicate is exercised.
    const firstTransportId = `duplicate-a-${randomUUID()}`;
    const secondTransportId = `duplicate-b-${randomUUID()}`;
    const duplicateData = {
      outboxId: seeded.outboxId,
      expectedAttempt: 1,
    } as const;
    const options = { removeOnComplete: true, removeOnFail: true } as const;

    await Promise.all([
      first.queue.add(TASK_SYNC_OUTBOX_JOB_NAME, duplicateData, {
        ...options,
        jobId: firstTransportId,
      }),
      first.queue.add(TASK_SYNC_OUTBOX_JOB_NAME, duplicateData, {
        ...options,
        jobId: secondTransportId,
      }),
    ]);

    await waitFor(async () =>
      activeDeliveries.length === 2 && heldResponses.has(seeded.outboxId),
    );
    expect(new Set(activeDeliveries.map((delivery) => delivery.worker))).toEqual(
      new Set(["first", "second"]),
    );
    expect(new Set(activeDeliveries.map((delivery) => delivery.jobId))).toEqual(
      new Set([firstTransportId, secondTransportId]),
    );
    const release = heldResponses.get(seeded.outboxId);
    if (!release) throw new Error("Expected held provider response");
    heldResponses.delete(seeded.outboxId);
    heldOutboxes.delete(seeded.outboxId);
    release();

    await waitFor(async () => {
      const row = singleRow(
        await setup.query(`SELECT "status" FROM "sync_outbox" WHERE "id" = $1`, [seeded.outboxId]),
      );
      return row.status === "succeeded";
    });
    await waitFor(async () => {
      const jobs = await Promise.all([
        first.queue.getJob(firstTransportId),
        first.queue.getJob(secondTransportId),
      ]);
      return jobs.every((job) => job === undefined);
    });
    expect(socketCalls).toHaveLength(1);
    expect(providerSideEffects).toBe(1);
    expect(
      singleRow(
        await setup.query(`SELECT "attempts" FROM "sync_outbox" WHERE "id" = $1`, [seeded.outboxId]),
      ).attempts,
    ).toBe(1);
  });

  it("persists 60/300/1800 second delayed wakeups using PostgreSQL timestamps and no Bull retry state", async () => {
    const context = await createWorkerContext();
    const first = await seedPendingOutbox();
    const second = await seedPendingOutbox();
    const third = await seedPendingOutbox();
    retriableOutboxes.add(first.outboxId);
    retriableOutboxes.add(second.outboxId);
    retriableOutboxes.add(third.outboxId);
    await makeRetryWait(second.outboxId, 1, "-1 second");
    await makeRetryWait(third.outboxId, 2, "-1 second");

    await context.recovery.runOnce();

    const cases = [
      { outboxId: first.outboxId, attempt: 1, nextAttempt: 2, delay: 60_000 },
      { outboxId: second.outboxId, attempt: 2, nextAttempt: 3, delay: 300_000 },
      { outboxId: third.outboxId, attempt: 3, nextAttempt: 4, delay: 1_800_000 },
    ] as const;
    for (const expected of cases) {
      await waitFor(async () => {
        const row = singleRow(
          await setup.query(
            `SELECT "status", "attempts" FROM "sync_outbox" WHERE "id" = $1`,
            [expected.outboxId],
          ),
        );
        return row.status === "retry_wait" && row.attempts === expected.attempt;
      });
      const row = singleRow(
        await setup.query(
          `SELECT "updatedAt", "nextAttemptAt" FROM "sync_outbox" WHERE "id" = $1`,
          [expected.outboxId],
        ),
      );
      if (!(row.updatedAt instanceof Date) || !(row.nextAttemptAt instanceof Date)) {
        throw new Error("Retry timestamps were not returned as dates");
      }
      const job = await context.queue.getJob(
        taskSyncOutboxJobId(expected.outboxId, expected.nextAttempt),
      );
      expect(job).toBeDefined();
      expect(await job?.getState()).toBe("delayed");
      expect(job?.timestamp).toBe(row.updatedAt.valueOf());
      expect(job?.delay).toBe(expected.delay);
      expect(row.nextAttemptAt.valueOf() - row.updatedAt.valueOf()).toBe(expected.delay);
      // BullMQ normalizes an omitted `attempts` option to zero when hydrating
      // the stored job. Zero, together with no backoff, proves that Bull owns
      // no retry state for this delivery.
      expect(job?.opts.attempts).toBe(0);
      expect(job?.opts.backoff).toBeUndefined();
    }
    expect(socketCalls).toHaveLength(3);
    expect(context.terminalFailures.reported).toEqual([]);
  });

  it("reports a non-retriable terminal settlement through the required sink", async () => {
    const context = await createWorkerContext(new NonRetriableExecutor());
    const seeded = await seedPendingOutbox();
    await context.recovery.runOnce();
    await waitFor(async () => {
      const row = singleRow(
        await setup.query(
          `SELECT "status" FROM "sync_outbox" WHERE "id"=$1`,
          [seeded.outboxId],
        ),
      );
      return row.status === "failed";
    });
    expect(context.terminalFailures.reported).toEqual([seeded.outboxId]);
  });

  it("moves a real short-delay Bull probe from delayed to active", async () => {
    const queueName = `task-sync-delay-probe-${randomUUID()}`;
    const probePrefix = `${bullPrefix}-probe`;
    const queue = new Queue<{ readonly marker: string }>(queueName, {
      connection: { url: redisUrl },
      prefix: probePrefix,
    });
    let resolveActive: ((marker: string) => void) | undefined;
    const active = new Promise<string>((resolveMarker) => {
      resolveActive = resolveMarker;
    });
    const worker = new Worker<{ readonly marker: string }>(
      queueName,
      async (job) => {
        resolveActive?.(job.data.marker);
      },
      { connection: { url: redisUrl }, prefix: probePrefix },
    );
    try {
      await Promise.all([queue.waitUntilReady(), worker.waitUntilReady()]);
      const job = await queue.add("probe", { marker: "activated" }, { delay: 150 });
      expect(await job.getState()).toBe("delayed");
      await expect(active).resolves.toBe("activated");
    } finally {
      await worker.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it("keeps a delayed stable job across Queue and Worker close then reopen", async () => {
    const firstContext = await createWorkerContext();
    const seeded = await seedPendingOutbox();
    await makeRetryWait(seeded.outboxId, 1, "10 minutes");
    await firstContext.recovery.runOnce();
    const jobId = taskSyncOutboxJobId(seeded.outboxId, 2);
    await waitFor(async () => (await firstContext.queue.getJob(jobId)) !== undefined);

    await closeContext(firstContext);
    const reopenedQueue = new Queue(TASK_SYNC_OUTBOX_QUEUE_NAME, {
      connection: { url: redisUrl },
      prefix: bullPrefix,
    });
    try {
      const persisted = await reopenedQueue.getJob(jobId);
      expect(persisted).toBeDefined();
      expect(await persisted?.getState()).toBe("delayed");
    } finally {
      await reopenedQueue.close();
    }

    const secondContext = await createWorkerContext();
    const stillPersisted = await secondContext.queue.getJob(jobId);
    expect(stillPersisted).toBeDefined();
    expect(await stillPersisted?.getState()).toBe("delayed");
  });

  it("recovers an expired lease, rejects its stale owner and schedules the next stable attempt", async () => {
    const context = await createWorkerContext();
    const seeded = await seedPendingOutbox();
    const staleFence = randomUUID();
    await makeProcessing(seeded.outboxId, 1, staleFence, "expired");

    await context.recovery.runOnce();

    const row = singleRow(
      await setup.query(
        `SELECT "status", "attempts", "nextAttemptAt", "claimedBy", "lastErrorKind"
         FROM "sync_outbox" WHERE "id" = $1`,
        [seeded.outboxId],
      ),
    );
    expect(row).toMatchObject({
      status: "retry_wait",
      attempts: 1,
      claimedBy: null,
      lastErrorKind: "lease_expired",
    });
    expect(row.nextAttemptAt).toBeInstanceOf(Date);
    const nextJob = await context.queue.getJob(taskSyncOutboxJobId(seeded.outboxId, 2));
    expect(nextJob).toBeDefined();
    expect(await nextJob?.getState()).toBe("delayed");
    const staleSettlement = await context.module.get(TaskSyncOutboxStore).settleSuccess(
      seeded.outboxId,
      1,
      staleFence,
      { resourceId: "stale-resource", revision: 99 },
      "stale-request",
    );
    expect(staleSettlement).toBeNull();
    expect(socketCalls).toHaveLength(0);
    expect(context.terminalFailures.reported).toEqual([]);
  });

  it("treats stale, future and early Bull jobs as no-ops then repairs the legitimate delayed wakeup", async () => {
    const context = await createWorkerContext();
    const seeded = await seedPendingOutbox();
    await makeRetryWait(seeded.outboxId, 1, "10 minutes");
    const options = { removeOnComplete: true, removeOnFail: true } as const;

    await Promise.all([
      context.queue.add(
        TASK_SYNC_OUTBOX_JOB_NAME,
        { outboxId: seeded.outboxId, expectedAttempt: 1 },
        { ...options, jobId: taskSyncOutboxJobId(seeded.outboxId, 1) },
      ),
      context.queue.add(
        TASK_SYNC_OUTBOX_JOB_NAME,
        { outboxId: seeded.outboxId, expectedAttempt: 2 },
        { ...options, jobId: taskSyncOutboxJobId(seeded.outboxId, 2) },
      ),
      context.queue.add(
        TASK_SYNC_OUTBOX_JOB_NAME,
        { outboxId: seeded.outboxId, expectedAttempt: 3 },
        { ...options, jobId: taskSyncOutboxJobId(seeded.outboxId, 3) },
      ),
    ]);
    await waitFor(async () => {
      const jobs = await Promise.all([
        context.queue.getJob(taskSyncOutboxJobId(seeded.outboxId, 1)),
        context.queue.getJob(taskSyncOutboxJobId(seeded.outboxId, 2)),
        context.queue.getJob(taskSyncOutboxJobId(seeded.outboxId, 3)),
      ]);
      return jobs.every((job) => job === undefined);
    });
    const noOpRow = singleRow(
      await setup.query(
        `SELECT "status", "attempts" FROM "sync_outbox" WHERE "id" = $1`,
        [seeded.outboxId],
      ),
    );
    expect(noOpRow).toMatchObject({ status: "retry_wait", attempts: 1 });
    expect(socketCalls).toHaveLength(0);
    expect(context.terminalFailures.reported).toEqual([]);

    await context.recovery.runOnce();
    const repaired = await context.queue.getJob(taskSyncOutboxJobId(seeded.outboxId, 2));
    expect(repaired).toBeDefined();
    expect(await repaired?.getState()).toBe("delayed");
  });

  it("makes an expired fourth attempt terminal and never creates an attempt-five job", async () => {
    const context = await createWorkerContext();
    const seeded = await seedPendingOutbox();
    await makeProcessing(seeded.outboxId, 4, randomUUID(), "expired");

    await context.recovery.runOnce();

    const row = singleRow(
      await setup.query(
        `SELECT "status", "attempts", "nextAttemptAt", "processedAt", "lastErrorKind"
         FROM "sync_outbox" WHERE "id" = $1`,
        [seeded.outboxId],
      ),
    );
    expect(row).toMatchObject({
      status: "failed",
      attempts: 4,
      nextAttemptAt: null,
      lastErrorKind: "lease_expired",
    });
    expect(row.processedAt).toBeInstanceOf(Date);
    expect(await context.queue.getJobCounts()).toMatchObject({
      active: 0,
      delayed: 0,
      waiting: 0,
    });
    expect(() => taskSyncOutboxJobId(seeded.outboxId, 5)).toThrow(
      "attempt must be an integer from 1 through 4",
    );
    expect(socketCalls).toHaveLength(0);
    expect(context.terminalFailures.reported).toEqual([seeded.outboxId]);
  });

  it("repairs multiple PostgreSQL-only batches but bounds each recovery tick", async () => {
    const context = await createWorkerContext(new SocketExecutor(endpoint), {
      recoveryBatchSize: 2,
    });
    await context.module.get(TaskSyncOutboxWorker).worker.pause(true);
    const seeded = await Promise.all(
      Array.from({ length: 21 }, () => seedPendingOutbox()),
    );
    for (const outbox of seeded) {
      expect(
        await context.queue.getJob(taskSyncOutboxJobId(outbox.outboxId, 1)),
      ).toBeUndefined();
    }

    await context.recovery.runOnce();

    let repairedCount = 0;
    for (const outbox of seeded) {
      const repaired = await context.queue.getJob(
        taskSyncOutboxJobId(outbox.outboxId, 1),
      );
      if (repaired) {
        repairedCount += 1;
        // G55-B：worker 处于 pause(true)（不 drain）但 concurrency:2 的 autorun
        // poll loop 仍可能在 recovery.runOnce() 刚把 job 灌入队列的同一时刻抢先
        // moveToActive，导致此处immediate读到"active"而非稳定态"waiting"——纯
        // 观测竞态，非产品逻辑问题。用 waitFor 等到目标态稳定出现再断言，退出
        // 条件仍是断言本身的目标值"waiting"，超时即 throw（fail），不放宽为
        // "非active即可"、不改期望值。
        await waitFor(async () => (await repaired.getState()) === "waiting");
        expect(await repaired.getState()).toBe("waiting");
      }
    }
    expect(repairedCount).toBe(20);
    context.module.get(TaskSyncOutboxWorker).worker.resume();
    await waitFor(async () => {
      const rows: unknown = await setup.query(
        `SELECT "status", count(*)::integer AS "count"
         FROM "sync_outbox" WHERE "id" = ANY($1::uuid[]) GROUP BY "status"`,
        [seeded.map((outbox) => outbox.outboxId)],
      );
      return (
        Array.isArray(rows) &&
        rows.some((row) => isRecord(row) && row.status === "succeeded" && row.count === 20) &&
        rows.some((row) => isRecord(row) && row.status === "pending" && row.count === 1)
      );
    });
    expect(socketCalls).toHaveLength(20);
  });

  it("caps a large expired-lease batch at the same schedulable wakeup limit", async () => {
    const context = await createWorkerContext(new SocketExecutor(endpoint), {
      recoveryBatchSize: 1_000,
    });
    await context.module.get(TaskSyncOutboxWorker).worker.pause(true);
    await seedExpiredProcessingBacklog(1_001);

    await context.recovery.runOnce();

    const counts = singleRow(
      await setup.query(
        `SELECT
           count(*) FILTER (WHERE "status" = 'retry_wait')::integer AS "retryWait",
           count(*) FILTER (WHERE "status" = 'processing')::integer AS "processing"
         FROM "sync_outbox"`,
      ),
    );
    expect(counts).toMatchObject({ retryWait: 1_000, processing: 1 });
    expect(await context.queue.getJobCounts()).toMatchObject({
      active: 0,
      delayed: 1_000,
      waiting: 0,
    });
    expect(socketCalls).toHaveLength(0);
  });

  it("removes a pre-claim infrastructure failure so recovery can re-add the same stable ID", async () => {
    const context = await createWorkerContext();
    const seeded = await seedPendingOutbox();
    const dbNow = await databaseClock();
    const jobId = taskSyncOutboxJobId(seeded.outboxId, 1);
    const failed = nextWorkerFailure(context);
    await setup.query(`ALTER TABLE "sync_outbox" RENAME TO "sync_outbox_unavailable"`);
    try {
      await context.outboxQueue.enqueue({
        outboxId: seeded.outboxId,
        expectedAttempt: 1,
        dbNow,
        nextAttemptAt: dbNow,
      });
      await expect(failed).resolves.toBeInstanceOf(Error);
      await waitFor(async () => (await context.queue.getJob(jobId)) === undefined);
    } finally {
      await setup.query(`ALTER TABLE "sync_outbox_unavailable" RENAME TO "sync_outbox"`);
    }
    const untouched = singleRow(
      await setup.query(
        `SELECT "status", "attempts" FROM "sync_outbox" WHERE "id" = $1`,
        [seeded.outboxId],
      ),
    );
    expect(untouched).toMatchObject({ status: "pending", attempts: 0 });

    await context.recovery.runOnce();
    await waitFor(async () => {
      const row = singleRow(
        await setup.query(`SELECT "status" FROM "sync_outbox" WHERE "id" = $1`, [seeded.outboxId]),
      );
      return row.status === "succeeded";
    });
    expect(socketCalls).toHaveLength(1);
  });

  it("fails unsupported job names closed without touching PostgreSQL or HTTP", async () => {
    const context = await createWorkerContext();
    const seeded = await seedPendingOutbox();
    const failed = nextWorkerFailure(context);
    const unsupportedId = `unsupported-${randomUUID()}`;

    await context.queue.add(
      "task-sync-unsupported",
      { outboxId: seeded.outboxId, expectedAttempt: 1 },
      { jobId: unsupportedId, removeOnComplete: true, removeOnFail: true },
    );

    await expect(failed).resolves.toThrow("job contract is invalid");
    await waitFor(async () => (await context.queue.getJob(unsupportedId)) === undefined);
    expect(
      singleRow(
        await setup.query(
          `SELECT "status", "attempts" FROM "sync_outbox" WHERE "id" = $1`,
          [seeded.outboxId],
        ),
      ),
    ).toMatchObject({ status: "pending", attempts: 0 });
    expect(socketCalls).toHaveLength(0);
  });

  it("re-delivers one provider effect after a child crashes between HTTP success and settlement", async () => {
    const seeded = await seedPendingOutbox();
    const child = spawnCrashWorker();
    try {
      const success = await waitForChildEvent(child, "provider_success");
      expect(success).toMatchObject({
        outboxId: seeded.outboxId,
        idempotencyKey: `outbox-${seeded.outboxId}`,
      });
      await waitFor(async () => {
        const row = singleRow(
          await setup.query(
            `SELECT "status", "attempts" FROM "sync_outbox" WHERE "id" = $1`,
            [seeded.outboxId],
          ),
        );
        return row.status === "processing" && row.attempts === 1;
      });
      expect(providerSideEffects).toBe(1);
      expect(child.kill("SIGKILL")).toBe(true);
      await within(once(child, "exit").then(() => undefined), 10_000);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }

    expect(
      singleRow(
        await setup.query(
          `SELECT "status", "attempts", "providerReceipt", "providerRequestId"
           FROM "sync_outbox" WHERE "id" = $1`,
          [seeded.outboxId],
        ),
      ),
    ).toMatchObject({
      status: "processing",
      attempts: 1,
      providerReceipt: null,
      providerRequestId: null,
    });

    await setup.query(
      `UPDATE "sync_outbox" SET "leaseUntil" = clock_timestamp() - interval '1 second' WHERE "id" = $1`,
      [seeded.outboxId],
    );
    const context = await createWorkerContext();
    const retryJobId = taskSyncOutboxJobId(seeded.outboxId, 2);
    const delayed = await context.queue.getJob(retryJobId);
    expect(delayed).toBeDefined();
    expect(await delayed?.getState()).toBe("delayed");
    await delayed?.remove();
    await setup.query(
      `UPDATE "sync_outbox" SET "nextAttemptAt" = clock_timestamp() - interval '1 second' WHERE "id" = $1`,
      [seeded.outboxId],
    );

    await context.recovery.runOnce();

    await waitFor(async () => {
      const row = singleRow(
        await setup.query(
          `SELECT "status", "attempts" FROM "sync_outbox" WHERE "id" = $1`,
          [seeded.outboxId],
        ),
      );
      return row.status === "succeeded" && row.attempts === 2;
    });
    expect(providerSideEffects).toBe(1);
    expect(socketCalls).toHaveLength(2);
    expect(socketCalls.map((call) => call.idempotencyKey)).toEqual([
      `outbox-${seeded.outboxId}`,
      `outbox-${seeded.outboxId}`,
    ]);
    expect(
      singleRow(
        await setup.query(
          `SELECT "providerReceipt", "providerRequestId" FROM "sync_outbox" WHERE "id" = $1`,
          [seeded.outboxId],
        ),
      ),
    ).toMatchObject({
      providerReceipt: { resourceId: `resource-${seeded.outboxId}`, revision: 1 },
      providerRequestId: "request-1",
    });
  });

  it("aborts a slow socket before lease expiry while recovery leaves the active lease alone", async () => {
    const context = await createWorkerContext(new SocketExecutor(endpoint), {
      leaseSeconds: 30,
      executionTimeoutSeconds: 5,
    });
    const seeded = await seedPendingOutbox();
    slowOutboxes.add(seeded.outboxId);
    await context.recovery.runOnce();
    let leaseUntil: Date | undefined;
    await waitFor(async () => {
      const row = singleRow(
        await setup.query(
          `SELECT "status", "leaseUntil" FROM "sync_outbox" WHERE "id" = $1`,
          [seeded.outboxId],
        ),
      );
      if (row.status !== "processing" || !(row.leaseUntil instanceof Date)) return false;
      leaseUntil = row.leaseUntil;
      return true;
    });
    const dbNow = await databaseClock();
    if (!leaseUntil) throw new Error("Expected active execution lease");
    expect(leaseUntil.valueOf() - dbNow.valueOf()).toBeGreaterThan(15_000);

    await context.recovery.runOnce();

    expect(
      singleRow(
        await setup.query(
          `SELECT "status", "attempts" FROM "sync_outbox" WHERE "id" = $1`,
          [seeded.outboxId],
        ),
      ),
    ).toMatchObject({ status: "processing", attempts: 1 });
    await waitFor(async () => {
      const row = singleRow(
        await setup.query(
          `SELECT "status", "lastErrorKind" FROM "sync_outbox" WHERE "id" = $1`,
          [seeded.outboxId],
        ),
      );
      return row.status === "retry_wait" && row.lastErrorKind === "execution_timeout";
    }, 10_000);
    expect(socketCalls).toHaveLength(1);
    expect(providerSideEffects).toBe(0);
    const retry = await context.queue.getJob(taskSyncOutboxJobId(seeded.outboxId, 2));
    expect(retry).toBeDefined();
    expect(await retry?.getState()).toBe("delayed");
  });

  it("keeps the timeout authoritative when an abort handler synchronously resolves a valid result", async () => {
    const context = await createWorkerContext(
      new ResolveSynchronouslyOnAbortExecutor(),
      { leaseSeconds: 30, executionTimeoutSeconds: 5 },
    );
    const seeded = await seedPendingOutbox();
    await context.recovery.runOnce();

    await waitFor(async () => {
      const row = singleRow(
        await setup.query(
          `SELECT "status" FROM "sync_outbox" WHERE "id" = $1`,
          [seeded.outboxId],
        ),
      );
      return row.status === "retry_wait" || row.status === "succeeded";
    }, 10_000);
    expect(
      singleRow(
        await setup.query(
          `SELECT "status", "lastErrorKind", "providerReceipt", "providerRequestId"
           FROM "sync_outbox" WHERE "id" = $1`,
          [seeded.outboxId],
        ),
      ),
    ).toMatchObject({
      status: "retry_wait",
      lastErrorKind: "execution_timeout",
      providerReceipt: null,
      providerRequestId: null,
    });
  });

  it("requires an explicit executor and closes Queue, Worker and recovery timer cleanly", async () => {
    const config = resolveTaskSyncWorkerConfig({
      REDIS_URL: redisUrl,
      TASK_SYNC_RETRY_SECONDS: "60,300,1800",
      TASK_SYNC_OUTBOX_LEASE_SECONDS: "120",
      TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS: "90",
      TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS: "300",
      TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE: "100",
    });
    expect(() =>
      TaskSyncWorkerModule.register({
        config,
        bullPrefix,
        imports: [],
        executorProvider: {
          provide: Symbol("wrong-executor-token"),
          useValue: new SocketExecutor(endpoint),
        },
        terminalFailureSinkProvider: {
          provide: TASK_SYNC_TERMINAL_FAILURE_SINK,
          useValue: new RecordingTerminalFailureSink(),
        },
        successSinkProvider: {
          provide: TASK_SYNC_SUCCESS_SINK,
          useValue: new RecordingSuccessSink(),
        },
      }),
    ).toThrow("requires an explicit TaskSync Outbox executor provider");

    expect(() =>
      TaskSyncWorkerModule.register({
        config,
        bullPrefix,
        imports: [],
        executorProvider: {
          provide: TASK_SYNC_OUTBOX_EXECUTION_PORT,
          useValue: new SocketExecutor(endpoint),
        },
        terminalFailureSinkProvider: {
          provide: Symbol("wrong-terminal-sink-token"),
          useValue: new RecordingTerminalFailureSink(),
        },
        successSinkProvider: {
          provide: TASK_SYNC_SUCCESS_SINK,
          useValue: new RecordingSuccessSink(),
        },
      }),
    ).toThrow("requires an explicit terminal failure sink provider");

    const context = await createWorkerContext();
    await context.module.get(TaskSyncOutboxWorker).worker.waitUntilReady();
    await within(closeContext(context), 5_000);
    const reopened = new Queue(TASK_SYNC_OUTBOX_QUEUE_NAME, {
      connection: { url: redisUrl },
      prefix: bullPrefix,
    });
    await within(reopened.waitUntilReady().then(() => undefined), 5_000);
    await within(reopened.close(), 5_000);
  });

  it("rejects a missing success sink provider from the dynamic module", () => {
    const config = resolveTaskSyncWorkerConfig({
      REDIS_URL: redisUrl,
      TASK_SYNC_RETRY_SECONDS: "60,300,1800",
      TASK_SYNC_OUTBOX_LEASE_SECONDS: "120",
      TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS: "90",
      TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS: "300",
      TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE: "100",
    });
    const missingSuccessProvider = {
      config,
      bullPrefix,
      imports: [],
      executorProvider: {
        provide: TASK_SYNC_OUTBOX_EXECUTION_PORT,
        useValue: new SocketExecutor(endpoint),
      },
      terminalFailureSinkProvider: {
        provide: TASK_SYNC_TERMINAL_FAILURE_SINK,
        useValue: new RecordingTerminalFailureSink(),
      },
    };

    expect(() =>
      Reflect.apply(TaskSyncWorkerModule.register, TaskSyncWorkerModule, [
        missingSuccessProvider,
      ]),
    ).toThrow("requires an explicit success sink provider");
  });

  it("rejects a success sink provider registered under the wrong token", () => {
    const config = resolveTaskSyncWorkerConfig({
      REDIS_URL: redisUrl,
      TASK_SYNC_RETRY_SECONDS: "60,300,1800",
      TASK_SYNC_OUTBOX_LEASE_SECONDS: "120",
      TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS: "90",
      TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS: "300",
      TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE: "100",
    });

    expect(() =>
      TaskSyncWorkerModule.register({
        config,
        bullPrefix,
        imports: [],
        executorProvider: {
          provide: TASK_SYNC_OUTBOX_EXECUTION_PORT,
          useValue: new SocketExecutor(endpoint),
        },
        terminalFailureSinkProvider: {
          provide: TASK_SYNC_TERMINAL_FAILURE_SINK,
          useValue: new RecordingTerminalFailureSink(),
        },
        successSinkProvider: {
          provide: Symbol("wrong-success-sink-token"),
          useValue: new RecordingSuccessSink(),
        },
      }),
    ).toThrow("requires an explicit success sink provider");
  });
});
