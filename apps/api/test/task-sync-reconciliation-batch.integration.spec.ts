// Task4F-S5 real-PostgreSQL + typed local HTTP integration suite for the
// nightly (03:00 Asia/Shanghai) batch reconciliation entry point.
//
// Unlike `task-sync-reconciliation.integration.spec.ts` (which manually
// `new`s `TaskSyncService`/`TaskSyncObservationService` to bypass DI — see
// that file's `service()`/`observationService()` helpers), this suite boots
// the real `TaskSyncModule` through Nest's DI container
// (`createSafeTestingModule({ imports: [...] }).compile()` +
// `moduleRef.get(...)`) specifically to prove requirement #1 of the S5 card:
// `TaskSyncService`/`TaskSyncObservationService` are now real, resolvable DI
// providers, not classes only ever constructed by hand in tests.
//
// G64: `TaskSyncModule` transitively imports `NotificationModule` →
// `ImGatewayModule`, so booting it for real (like the sibling
// `task-sync-reconciliation.integration.spec.ts`) hits the same teardown-hang
// hazard (`FeishuEventSubscriber`/`NotificationRequiredDeliveryRecoveryService`/
// `AnnouncementDeliveryRecoveryService`) — use `createSafeTestingModule`
// instead of bare `Test.createTestingModule` (see `test-support/safe-testing-module.ts`).
import "reflect-metadata";
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestingModule } from "@nestjs/testing";
import { ScheduleModule, SchedulerRegistry } from "@nestjs/schedule";
import { TypeOrmModule, getDataSourceToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AppDataSource } from "../src/data-source";
import { ALL_ENTITIES } from "../src/entities";
import type {
  ImChannelAdapter,
  ImTarget,
  MessagePayload,
  SendResult,
} from "../src/modules/im-gateway/im-channel-adapter.interface";
import { IM_CHANNEL_REGISTRY } from "../src/modules/notification/channels/im-channel.registry";
import { NotificationRecord } from "../src/modules/notification/entities/notification-record.entity";
import { createSafeTestingModule } from "../test-support/safe-testing-module";
import { TaskSyncModule } from "../src/modules/task-sync/task-sync.module";
import { TaskSyncObservationService } from "../src/modules/task-sync/task-sync-observation.service";
import { TaskSyncReconciliationBatchService } from "../src/modules/task-sync/task-sync-reconciliation-batch.service";
import { TaskSyncService } from "../src/modules/task-sync/task-sync.service";

/**
 * Independent finding surfaced while fixing this suite's stale-test bug
 * (see `AUDIT-S5-SOL-RE.md`'s stale-test item and `BASELINE_FIELDS` below):
 * fixing the Chinese/English field-key mismatch alone left one test still
 * red — `FeishuAdapter.getClient()`
 * (`src/modules/im-gateway/feishu/feishu.adapter.ts:356`) hardcodes
 * `domain: Domain.Feishu` (the `@larksuiteoapi/node-sdk` real
 * `https://open.feishu.cn` endpoint) and never reads `FEISHU_BASE_URL` —
 * that env var only redirects the hand-rolled REST clients under
 * `modules/integrations/feishu/*` (used for docx/bitable reads), a
 * completely separate stack. That is *correct* production behaviour
 * (real immediate IM sends must hit the real Feishu API via
 * `IM_CHANNEL_REGISTRY.feishu` → `FeishuAdapter`), but it means this
 * suite's `BatchProtocol`'s `/open-apis/im/v1/messages` route — added
 * specifically "so the admin-summary notification test exercises a real
 * feishu send instead of asserting only a NO_AVAILABLE_CHANNEL failure
 * record" (see file header) — was never actually reachable through the
 * real DI-wired `IM_CHANNEL_REGISTRY`: booting `TaskSyncModule` for real
 * silently made the "sends the admin summary" test perform a *live*
 * network call to the real Feishu API using fake test credentials
 * (confirmed via a direct probe: this sandbox has outbound internet
 * access; the call reaches the real `tenant_access_token` endpoint and is
 * correctly rejected as invalid credentials, `code: 10003`). No production
 * code is at fault — production is supposed to hit the real endpoint. This
 * is purely a test-isolation gap, fixed the same way
 * `notification.spec.ts`'s `FakeFeishuAdapter` already does elsewhere in
 * this codebase for the identical reason: override `IM_CHANNEL_REGISTRY`
 * with a test-only adapter that performs a real HTTP round trip to the
 * local `BatchProtocol` simulator instead of the real `FeishuAdapter`.
 * Zero production code touched.
 */
class LocalFeishuMessageAdapter implements ImChannelAdapter {
  constructor(private readonly messagesUrl: URL) {}

  async sendMessage(target: ImTarget, payload: MessagePayload): Promise<SendResult> {
    const response = await fetch(this.messagesUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        receive_id: target.imUserId ?? target.chatId ?? "",
        msg_type: "text",
        content: JSON.stringify({ text: payload.text }),
      }),
    });
    const body = (await response.json()) as {
      readonly code?: number;
      readonly data?: { readonly message_id?: string };
    };
    if (!response.ok || body.code !== 0) {
      return { success: false, errorCode: "LOCAL_SIMULATOR_SEND_FAILED" };
    }
    return { success: true, messageId: body.data?.message_id };
  }

  async sendCard(): Promise<SendResult> {
    return { success: true };
  }

  onEvent(): void {
    /* 本测试不涉及事件接收 */
  }

  verifySignature(): boolean {
    return true;
  }
}

interface SeedFacts {
  readonly taskId: string;
  readonly bindingId: string;
  readonly creatorMemberId: string;
}

function databaseUrl(): string {
  const configured = AppDataSource.options.url;
  if (typeof configured !== "string" || configured.trim().length === 0) {
    throw new Error("DATABASE_URL is required for the batch reconciliation suite");
  }
  return configured;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

function quoteDatabase(database: string): string {
  if (!/^task_sync_batch_[0-9a-f]+$/u.test(database)) {
    throw new Error("Unsafe batch reconciliation test database name");
  }
  return `"${database}"`;
}

/** Minimal typed local HTTP stand-in for the real Feishu open platform —
 * same technique as `task-sync-reconciliation.integration.spec.ts`'s
 * `ObservationProtocol`, extended with an `im/v1/messages` route so the
 * admin-summary notification test exercises a real feishu send instead of
 * asserting only a "NO_AVAILABLE_CHANNEL" failure record. */
class BatchProtocol {
  documentTitle = "Baseline title";
  documentBody = "Baseline body";
  documentRevision = 7;
  bitableFields: Readonly<Record<string, unknown>> = {};
  editorOpenId = "ou-editor";
  messagesSent = 0;
  private readonly server = createServer((request, response) => {
    void this.route(request, response).catch((error: unknown) => {
      response.destroy(error instanceof Error ? error : new Error("protocol error"));
    });
  });

  async start(): Promise<URL> {
    await new Promise<void>((resolveListen) => this.server.listen(0, "127.0.0.1", resolveListen));
    const address = this.server.address() as AddressInfo;
    return new URL(`http://127.0.0.1:${address.port}/open-apis/`);
  }

  reset(fields: Readonly<Record<string, unknown>>): void {
    this.documentTitle = "Baseline title";
    this.documentBody = "Baseline body";
    this.documentRevision = 7;
    this.bitableFields = fields;
    this.editorOpenId = "ou-editor";
  }

  async close(): Promise<void> {
    await new Promise<void>((resolveClose, reject) =>
      this.server.close((error) => (error ? reject(error) : resolveClose())),
    );
  }

  private async route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = request.url ?? "";
    if (url.includes("tenant_access_token")) {
      this.send(response, 200, { code: 0, tenant_access_token: "tenant-test", expire: 7200 });
      return;
    }
    if (url.includes("/docx/v1/documents/doc-test/blocks")) {
      this.send(response, 200, {
        code: 0,
        data: {
          items: [
            { block_id: "doc-test", block_type: 1, page: { elements: [], style: {} }, children: ["body"] },
            {
              block_id: "body",
              block_type: 2,
              parent_id: "doc-test",
              text: { elements: [{ text_run: { content: this.documentBody, text_element_style: {} } }], style: {} },
            },
          ],
          has_more: false,
        },
      });
      return;
    }
    if (url.endsWith("/docx/v1/documents/doc-test")) {
      this.send(response, 200, {
        code: 0,
        data: { document: { document_id: "doc-test", revision_id: this.documentRevision, title: this.documentTitle } },
      });
      return;
    }
    if (url.includes("/bitable/v1/apps/app-test/tables/table-test/records/record-test")) {
      this.send(response, 200, {
        code: 0,
        data: {
          record: {
            record_id: "record-test",
            fields: this.bitableFields,
            last_modified_by: { id: this.editorOpenId, name: "Editor" },
            last_modified_time: 1_700_000_000_000,
          },
        },
      });
      return;
    }
    if (url.startsWith("/open-apis/im/v1/messages")) {
      this.messagesSent += 1;
      this.send(response, 200, { code: 0, data: { message_id: `msg-${this.messagesSent}` } });
      return;
    }
    this.send(response, 404, { code: 404 });
  }

  private send(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  }
}

// Field keys must match `TASK_SYNC_PRODUCTION_BITABLE_FIELD_MAPPING`
// (`task-sync.module.ts`) — this suite boots the real `TaskSyncModule`
// through Nest DI (see file header), so `TaskSyncObservationService` is
// constructed with the *production* mapping (physical Bitable column names
// in Chinese: 标题/截止时间/优先级/任务状态/负责人), not a test-only English
// mapping like the sibling `task-sync-reconciliation.integration.spec.ts`
// (which manually `new`s the service with its own `MAPPING` constant).
// Stale-test bug fixed: these keys used to be the English placeholders
// ("Deadline"/"Priority"/"Task status"/"Assignee"/"title") left over from
// before the production mapping was locked to the real Chinese field names,
// which made every `observe()` call throw `invalid_observation` (lookups
// against `record.fields["标题"]` etc. all missed) — see
// AUDIT-S5-SOL-RE.md's "stale-test" finding.
const BASELINE_FIELDS = Object.freeze({
  "标题": [{ text: "Baseline title" }],
  "截止时间": new Date("2030-01-02T03:04:05.000Z").valueOf(),
  "优先级": "中",
  "任务状态": "待派发",
  "负责人": [],
});

describe("TaskSyncReconciliationBatchService (real PostgreSQL + typed local HTTP, real DI)", () => {
  jest.setTimeout(120_000);

  const database = `task_sync_batch_${randomUUID().replaceAll("-", "")}`;
  const originalFeishuEnv: Record<string, string | undefined> = {};
  let admin: DataSource;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let protocol: BatchProtocol;
  let batchService: TaskSyncReconciliationBatchService;
  let sequence = 0;

  function setFeishuEnv(value: string, key: string): void {
    if (!(key in originalFeishuEnv)) originalFeishuEnv[key] = process.env[key];
    process.env[key] = value;
  }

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

    protocol = new BatchProtocol();
    const protocolBaseUrl = await protocol.start();
    // `FeishuClientProvider`/`resolveFeishuIntegrationConfig()` (the real DI
    // path this suite deliberately exercises, see file header) reads these
    // from `process.env`; `feishuBaseUrl()` only allows a loopback
    // `http://127.0.0.1:<port>/open-apis/` URL when `NODE_ENV==="test"`
    // (jest's default), matching this local simulator.
    setFeishuEnv(protocolBaseUrl.toString(), "FEISHU_BASE_URL");
    setFeishuEnv("batch-test-app", "FEISHU_APP_ID");
    setFeishuEnv("batch-test-secret", "FEISHU_APP_SECRET");
    setFeishuEnv("space-test", "FEISHU_WIKI_SPACE_ID");
    setFeishuEnv("folder-test", "FEISHU_TASK_FOLDER_NODE_TOKEN");
    setFeishuEnv("app-test", "FEISHU_BITABLE_APP_TOKEN");
    setFeishuEnv("table-test", "FEISHU_BITABLE_TABLE_ID");

    moduleRef = await createSafeTestingModule({
      imports: [
        TypeOrmModule.forRoot({ type: "postgres", url, entities: ALL_ENTITIES }),
        TaskSyncModule,
      ],
    })
      // See `LocalFeishuMessageAdapter`'s header comment: the real
      // `IM_CHANNEL_REGISTRY.feishu` (`FeishuAdapter`) hardcodes the real
      // Feishu domain and never reads `FEISHU_BASE_URL`, so it would bypass
      // `BatchProtocol` entirely and make a live external call. Route
      // immediate-send feishu traffic to the local simulator instead.
      .overrideProvider(IM_CHANNEL_REGISTRY)
      .useValue({
        feishu: new LocalFeishuMessageAdapter(
          new URL("im/v1/messages", protocolBaseUrl),
        ),
      })
      .compile();
    await moduleRef.init();
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    batchService = moduleRef.get(TaskSyncReconciliationBatchService);
  });

  afterAll(async () => {
    if (moduleRef) await moduleRef.close();
    if (protocol) await protocol.close();
    for (const [key, value] of Object.entries(originalFeishuEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (admin?.isInitialized) {
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabase(database)} WITH (FORCE)`);
      await admin.destroy();
    }
  });

  beforeEach(() => {
    protocol.reset(BASELINE_FIELDS);
  });

  // Every `it` below seeds its own bindings and asserts *absolute* scanned/
  // succeeded/failed/conflicted counts (not deltas) — without resetting
  // state between tests, bindings left `active` by an earlier test would
  // silently leak into a later test's "active" sweep and inflate its counts
  // (same problem `task-sync-run-finalizer.integration.spec.ts`'s own
  // `afterEach` truncate exists to prevent — mirrored here).
  afterEach(async () => {
    await dataSource.query(
      `TRUNCATE "notification_records", "sync_outbox", "sync_conflict_resolutions",
       "sync_conflicts", "sync_incidents", "sync_runs", "sync_snapshots", "sync_batches",
       "task_sync_bindings", "im_account_bindings", "tasks", "task_types", "members" CASCADE`,
    );
  });

  async function seed(
    overrides: { readonly status?: "active" | "conflicted" | "archived" } = {},
  ): Promise<SeedFacts> {
    sequence += 1;
    const marker = `batch-${sequence}-${randomUUID().slice(0, 8)}`;
    const creatorMemberId = randomUUID();
    const taskTypeId = randomUUID();
    const taskId = randomUUID();
    const bindingId = randomUUID();
    const snapshotId = randomUUID();
    await dataSource.query(
      `INSERT INTO "members" (
        "id","name","studentId","grade","phone","department","baseRole","status","authProvider"
      ) VALUES ($1,$2,$3,'2024',$4,'video','staff','active','invite_code')`,
      [creatorMemberId, `Batch Member ${marker}`, `SYNC-${marker}`, `138${String(sequence).padStart(8, "0")}`],
    );
    await dataSource.query(
      `INSERT INTO "task_types" ("id","code","displayName","deliveryReviewMode")
       VALUES ($1,$2,'Batch Sync Test','department_head_only')`,
      [taskTypeId, `batch-sync-${marker}`],
    );
    await dataSource.query(
      `INSERT INTO "tasks" (
        "id","taskNo","title","taskTypeId","shootStartAt","shootLocation","deliverableType",
        "deliverableDeadline","priority","sourceChannel","createdByMemberId","status"
      ) VALUES ($1,$2,'Baseline title',$3,clock_timestamp(),'test','document',
        '2030-01-02T03:04:05.000Z','medium','web_manual',$4,'pending_dispatch')`,
      [taskId, `TASK-${marker}`, taskTypeId, creatorMemberId],
    );
    await dataSource.query(
      `INSERT INTO "task_sync_bindings" (
        "id","taskId","documentId","bitableAppToken","bitableTableId","bitableRecordId","status"
      ) VALUES ($1,$2,'doc-test','app-test','table-test','record-test',$3)`,
      [bindingId, taskId, overrides.status ?? "active"],
    );
    const baseline = {
      title: "Baseline title",
      deliverableDeadline: "2030-01-02T03:04:05.000Z",
      priority: "medium",
      status: "pending_dispatch",
      assigneeMemberId: null,
      documentBody: "Baseline body",
    };
    await dataSource.query(
      `INSERT INTO "sync_snapshots" (
        "id","bindingId","generation","normalizedFields","documentBodySnapshot","bodySha256",
        "erpVersion","documentRevision","bitableFingerprint"
      ) VALUES ($1,$2,1,$3::jsonb,$4,$5,0,7,$6)`,
      [
        snapshotId,
        bindingId,
        JSON.stringify({ schemaVersion: 1, fields: baseline }),
        baseline.documentBody,
        createHash("sha256").update(baseline.documentBody).digest("hex"),
        "a".repeat(64),
      ],
    );
    await dataSource.query(
      `UPDATE "task_sync_bindings" SET "currentSnapshotId"=$2,"currentGeneration"=1 WHERE "id"=$1`,
      [bindingId, snapshotId],
    );
    return Object.freeze({ taskId, bindingId, creatorMemberId });
  }

  async function seedChairMember(): Promise<string> {
    const chairId = randomUUID();
    const marker = randomUUID().slice(0, 8);
    await dataSource.query(
      `INSERT INTO "members" (
        "id","name","studentId","grade","phone","department","baseRole","status","authProvider"
      ) VALUES ($1,$2,$3,'2024',$4,'video','chair','active','invite_code')`,
      [chairId, `Chair ${marker}`, `CHAIR-${marker}`, `137${marker.padStart(8, "0")}`],
    );
    await dataSource.query(
      `INSERT INTO "im_account_bindings" ("memberId","imChannel","imUserId","isPrimary")
       VALUES ($1,'feishu',$2,true)`,
      [chairId, `ou-chair-${marker}`],
    );
    return chairId;
  }

  it("resolves TaskSyncService/TaskSyncObservationService as real DI providers (not manually `new`-ed)", () => {
    const service = moduleRef.get(TaskSyncService);
    const observations = moduleRef.get(TaskSyncObservationService);
    expect(service).toBeInstanceOf(TaskSyncService);
    expect(observations).toBeInstanceOf(TaskSyncObservationService);
    expect(moduleRef.get(TaskSyncReconciliationBatchService)).toBeInstanceOf(
      TaskSyncReconciliationBatchService,
    );
  });

  it("sweeps active bindings via real Postgres + local Feishu and produces a real batch report", async () => {
    const a = await seed();
    const b = await seed();
    const c = await seed();

    const result = await batchService.runFullReconciliation({ source: "cron" });

    expect(result.skipped).toBe(false);
    expect(result.scannedCount).toBe(3);
    expect(result.succeededCount).toBe(3);
    expect(result.failedCount).toBe(0);
    expect(result.conflictedCount).toBe(0);

    const batchRows = await dataSource.query(
      `SELECT "status","scannedCount","succeededCount","failedCount","conflictedCount","finishedAt","summary"
       FROM "sync_batches" WHERE "id"=$1`,
      [result.batchId],
    );
    expect(batchRows).toEqual([
      {
        status: "succeeded",
        scannedCount: 3,
        succeededCount: 3,
        failedCount: 0,
        conflictedCount: 0,
        finishedAt: expect.any(Date),
        summary: expect.stringContaining("全绿"),
      },
    ]);

    const runCount = await dataSource.query(
      `SELECT count(*)::integer AS count FROM "sync_runs" WHERE "batchId"=$1`,
      [result.batchId],
    );
    expect(runCount).toEqual([{ count: 3 }]);
    void a;
    void b;
    void c;
  });

  it("classifies a genuine three-way conflict as conflictedCount and freezes the binding", async () => {
    const facts = await seed();
    protocol.reset({ ...BASELINE_FIELDS, "优先级": "紧急" });
    await dataSource.query(
      `UPDATE "tasks" SET "priority"='high' WHERE "id"=$1`,
      [facts.taskId],
    );

    const result = await batchService.runFullReconciliation({ source: "cron" });

    expect(result.scannedCount).toBe(1);
    expect(result.conflictedCount).toBe(1);
    expect(result.succeededCount).toBe(0);
    const status = await dataSource.query(
      `SELECT "status" FROM "task_sync_bindings" WHERE "id"=$1`,
      [facts.bindingId],
    );
    expect(status).toEqual([{ status: "conflicted" }]);
  });

  it("continues the sweep past a single binding's real observation failure (missing Bitable record) without aborting the batch", async () => {
    const healthy = await seed();
    const broken = await seed();
    await dataSource.query(
      `UPDATE "task_sync_bindings" SET "bitableRecordId"='missing-record' WHERE "id"=$1`,
      [broken.bindingId],
    );

    const result = await batchService.runFullReconciliation({ source: "cron" });

    expect(result.scannedCount).toBe(2);
    expect(result.succeededCount).toBe(1);
    expect(result.failedCount).toBe(1);
    expect(result.missingBitableRecordsCount).toBe(1);
    const batchStatus = await dataSource.query(
      `SELECT "status" FROM "sync_batches" WHERE "id"=$1`,
      [result.batchId],
    );
    expect(batchStatus).toEqual([{ status: "failed" }]);
    void healthy;
  });

  it("skips a concurrent invocation while a batch is already running (advisory lock reentrancy guard)", async () => {
    await seed();
    const before = await dataSource.query(`SELECT count(*)::integer AS count FROM "sync_batches"`);

    const [resultA, resultB] = await Promise.all([
      batchService.runFullReconciliation({ source: "cron" }),
      batchService.runFullReconciliation({ source: "cron" }),
    ]);

    const results = [resultA, resultB];
    const skipped = results.filter((result) => result.skipped);
    const processed = results.filter((result) => !result.skipped);
    expect(skipped).toHaveLength(1);
    expect(processed).toHaveLength(1);

    const after = await dataSource.query(`SELECT count(*)::integer AS count FROM "sync_batches"`);
    expect(after[0].count - before[0].count).toBe(1);
  });

  it("recovers a conflicted binding once all of its conflicts have a resolution row, incrementing recoveredCount", async () => {
    const facts = await seed({ status: "active" });
    protocol.reset({ ...BASELINE_FIELDS, "优先级": "紧急" });
    await dataSource.query(`UPDATE "tasks" SET "priority"='high' WHERE "id"=$1`, [facts.taskId]);
    const conflictResult = await batchService.runFullReconciliation({ source: "cron" });
    expect(conflictResult.conflictedCount).toBe(1);
    const bindingStatus = await dataSource.query(
      `SELECT "status" FROM "task_sync_bindings" WHERE "id"=$1`,
      [facts.bindingId],
    );
    expect(bindingStatus).toEqual([{ status: "conflicted" }]);

    const conflicts = await dataSource.query(
      `SELECT "id" FROM "sync_conflicts" WHERE "bindingId"=$1`,
      [facts.bindingId],
    );
    expect(conflicts).toHaveLength(1);
    await dataSource.query(
      `INSERT INTO "sync_conflict_resolutions" (
         "conflictId","decision","chosenSource","resolvedValue","resolvedByMemberId"
       ) VALUES ($1,'choose_source','erp','"high"'::jsonb,$2)`,
      [conflicts[0].id, facts.creatorMemberId],
    );
    // The now-conflicted binding must not re-enter the "active" sweep, or it
    // would be re-scanned for reconciliation instead of only being checked
    // for conflict recovery — assert the binding was excluded from this
    // round's active-only scan by seeding a second, unrelated active binding
    // and confirming the total scanned count only reflects it.
    const other = await seed({ status: "active" });

    const recoveryResult = await batchService.runFullReconciliation({ source: "cron" });

    expect(recoveryResult.recoveredCount).toBe(1);
    expect(recoveryResult.scannedCount).toBe(1);
    void other;
    const finalStatus = await dataSource.query(
      `SELECT "status" FROM "task_sync_bindings" WHERE "id"=$1`,
      [facts.bindingId],
    );
    expect(finalStatus).toEqual([{ status: "active" }]);
  });

  it("sends the admin summary through the real task_sync_report NotificationRule to chairs/system admins", async () => {
    const chairId = await seedChairMember();
    await seed();

    const before = protocol.messagesSent;
    const result = await batchService.runFullReconciliation({ source: "cron" });
    expect(result.skipped).toBe(false);

    expect(protocol.messagesSent).toBeGreaterThan(before);
    const records = await dataSource
      .getRepository(NotificationRecord)
      .find({ where: { recipientMemberId: chairId } });
    expect(records.length).toBeGreaterThan(0);
    expect(records[0]?.status).toBe("sent");
    expect(records[0]?.content).toContain("夜间对账批次");
  });

  it("does not throw and logs a warning when no chairs/system admins exist to receive the summary", async () => {
    await seed();
    await expect(
      batchService.runFullReconciliation({ source: "cron" }),
    ).resolves.toMatchObject({ skipped: false });
  });
});

describe("TaskSyncReconciliationCron schedule registration", () => {
  jest.setTimeout(60_000);

  const database = `task_sync_batch_${randomUUID().replaceAll("-", "")}`;
  let admin: DataSource;
  let moduleRef: TestingModule;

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
        ScheduleModule.forRoot(),
        TaskSyncModule,
      ],
    }).compile();
    await moduleRef.init();
  });

  afterAll(async () => {
    if (moduleRef) await moduleRef.close();
    if (admin?.isInitialized) {
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabase(database)} WITH (FORCE)`);
      await admin.destroy();
    }
  });

  it("registers a 03:00 Asia/Shanghai cron job named task-sync-reconciliation once TaskSyncModule is wired under ScheduleModule", () => {
    const registry = moduleRef.get(SchedulerRegistry);
    const job = registry.getCronJob("task-sync-reconciliation");
    expect(job).toBeDefined();
    // `cron`'s CronJob exposes the original cron time text via `.cronTime.source`
    // (`CronExpression.EVERY_DAY_AT_3AM` from `@nestjs/schedule` is the literal
    // 5-field string `"0 03 * * *"`, not a 6-field seconds-included string).
    expect(String((job as unknown as { cronTime: { source: unknown } }).cronTime.source)).toBe(
      "0 03 * * *",
    );
  });
});
