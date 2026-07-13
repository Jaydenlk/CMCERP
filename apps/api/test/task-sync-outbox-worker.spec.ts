import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getQueueToken } from "@nestjs/bullmq";
import { Test, type TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import type { Queue } from "bullmq";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "../src/entities";
import { resolveTaskSyncWorkerConfig } from "../src/config/external-integrations";
import {
  TASK_SYNC_OUTBOX_EXECUTION_PORT,
  type TaskSyncOutboxExecutionClaim,
  type TaskSyncOutboxExecutionPort,
  type TaskSyncOutboxExecutionResult,
} from "../src/modules/task-sync/task-sync-outbox-contracts";
import {
  TASK_SYNC_OUTBOX_QUEUE_NAME,
  TaskSyncOutboxQueue,
} from "../src/modules/task-sync/task-sync-outbox.queue";
import { TaskSyncOutboxRecoveryService } from "../src/modules/task-sync/task-sync-outbox-recovery.service";
import { TaskSyncWorkerModule } from "../src/modules/task-sync/task-sync-worker.module";

interface SeededOutbox {
  readonly outboxId: string;
}

interface WorkerContext {
  readonly module: TestingModule;
  readonly queue: Queue;
  readonly outboxQueue: TaskSyncOutboxQueue;
  readonly recovery: TaskSyncOutboxRecoveryService;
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
    if (!response.ok) throw new Error("Local socket executor failed");
    const payload: unknown = await response.json();
    if (!isRecord(payload)) throw new Error("Local socket response is invalid");
    return payload as unknown as TaskSyncOutboxExecutionResult;
  }
}

describe("TaskSync durable Outbox worker (real PostgreSQL, Redis and HTTP)", () => {
  jest.setTimeout(120_000);

  const baseDatabaseUrl = envValue("DATABASE_URL");
  const redisUrl = envValue("REDIS_URL");
  const bullPrefix = `task-sync-worker-${randomUUID()}`;
  const originalRedisUrl = process.env.REDIS_URL;
  let admin: DataSource;
  let setup: DataSource;
  let database: string;
  let testDatabaseUrl: string;
  let httpServer: Server;
  let endpoint: URL;
  let socketCalls: readonly Readonly<Record<string, unknown>>[] = [];
  const contexts: WorkerContext[] = [];

  beforeAll(async () => {
    process.env.REDIS_URL = redisUrl;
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
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            receipt: { resourceId: `resource-${String(body.outboxId)}`, revision: 1 },
            providerRequestId: `request-${socketCalls.length}`,
          }),
        );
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
    const cleanup = new (await import("bullmq")).Queue(TASK_SYNC_OUTBOX_QUEUE_NAME, {
      connection: { url: redisUrl },
      prefix: bullPrefix,
    });
    await cleanup.obliterate({ force: true });
    await cleanup.close();
    socketCalls = [];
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
    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
  });

  async function createWorkerContext(
    executor: TaskSyncOutboxExecutionPort = new SocketExecutor(endpoint),
  ): Promise<WorkerContext> {
    const config = resolveTaskSyncWorkerConfig({
      REDIS_URL: redisUrl,
      TASK_SYNC_RETRY_SECONDS: "60,300,1800",
      TASK_SYNC_OUTBOX_LEASE_SECONDS: "120",
      TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS: "90",
      TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS: "300",
      TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE: "100",
    });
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
          executorProvider: {
            provide: TASK_SYNC_OUTBOX_EXECUTION_PORT,
            useValue: executor,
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
    await setup.query(
      `INSERT INTO "sync_runs" ("id", "bindingId", "scope", "source") VALUES ($1, $2, 'full', 'system')`,
      [runId, bindingId],
    );
    await setup.query(
      `INSERT INTO "sync_outbox" (
         "id", "bindingId", "runId", "generation", "desiredPatch", "operation", "payload", "idempotencyKey"
       ) VALUES ($1, $2, $3, 1, '{"title":"deliver"}'::jsonb, 'upsert',
         '{"operation":"upsert","target":"document","changedFields":["title"]}'::jsonb, $4)`,
      [outboxId, bindingId, runId, `outbox-${outboxId}`],
    );
    return { outboxId };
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
});
