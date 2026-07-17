import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";

import "reflect-metadata";
import type { TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { getDataSourceToken } from "@nestjs/typeorm";
import { DataSource, type EntitySubscriberInterface } from "typeorm";
import { ALL_ENTITIES } from "../src/entities";
import { createSafeTestingModule } from "../test-support/safe-testing-module";
import { AppDataSource } from "../src/data-source";
import { FeishuAuthClient } from "../src/modules/integrations/feishu/feishu-auth.client";
import { FeishuBitableClient } from "../src/modules/integrations/feishu/feishu-bitable.client";
import { FeishuDocxClient } from "../src/modules/integrations/feishu/feishu-docx.client";
import { FeishuDriveClient } from "../src/modules/integrations/feishu/feishu-drive.client";
import { FeishuMessageClient } from "../src/modules/integrations/feishu/feishu-message.client";
import type { FeishuClients } from "../src/modules/integrations/feishu/feishu.module";
import { FeishuWikiClient } from "../src/modules/integrations/feishu/feishu-wiki.client";
import { TaskSyncTaskCommandPort } from "../src/modules/task-sync/task-sync-task-command.port";
import { TaskSyncModule } from "../src/modules/task-sync/task-sync.module";
import {
  requireTaskSyncBitableFieldMapping,
  encodeTaskSyncBitablePriority,
  encodeTaskSyncBitableStatus,
  TaskSyncObservationError,
  TaskSyncObservationService,
  type TaskSyncBitableFieldMapping,
  type TaskSyncObservation,
} from "../src/modules/task-sync/task-sync-observation.service";
import {
  TaskSyncService,
  type ReconcileBindingInput,
  type TaskSyncOutboxEnqueuePort,
} from "../src/modules/task-sync/task-sync.service";
import type { TaskSyncOutboxWakeup } from "../src/modules/task-sync/task-sync-outbox.store";

const MAPPING = Object.freeze({
  title: "__proto__",
  deliverableDeadline: "Deadline",
  priority: "Priority",
  status: "Task status",
  assigneeMemberId: "Assignee",
}) satisfies TaskSyncBitableFieldMapping;

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
}

class ObservationProtocol {
  readonly requests: RecordedRequest[] = [];
  readonly completedRequests: RecordedRequest[] = [];
  documentTitle = "Baseline title";
  documentBody = "Baseline body";
  documentRevision = 7;
  bitableFields: Readonly<Record<string, unknown>> = {};
  editorOpenId = "ou-editor";
  missingDocument = false;
  missingRecord = false;
  delayMs = 0;
  beforeExternalResponse?: () => Promise<void>;
  private readonly server = createServer((request, response) => {
    const recorded = Object.freeze({
      method: request.method ?? "",
      url: request.url ?? "",
    });
    response.once("finish", () => this.completedRequests.push(recorded));
    void this.route(request, response).catch((error: unknown) => {
      response.destroy(error instanceof Error ? error : new Error("protocol error"));
    });
  });

  async start(): Promise<URL> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address() as AddressInfo;
    return new URL(`http://127.0.0.1:${address.port}/open-apis/`);
  }

  reset(fields: Readonly<Record<string, unknown>>): void {
    this.requests.length = 0;
    this.completedRequests.length = 0;
    this.documentTitle = "Baseline title";
    this.documentBody = "Baseline body";
    this.documentRevision = 7;
    this.bitableFields = fields;
    this.editorOpenId = "ou-editor";
    this.missingDocument = false;
    this.missingRecord = false;
    this.delayMs = 0;
    this.beforeExternalResponse = undefined;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) =>
      this.server.close((error) => (error ? reject(error) : resolve())),
    );
  }

  private async route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = request.url ?? "";
    this.requests.push({ method: request.method ?? "", url });
    if (url.includes("tenant_access_token")) {
      this.send(response, 200, { code: 0, tenant_access_token: "tenant-test", expire: 7200 });
      return;
    }
    if (this.beforeExternalResponse) await this.beforeExternalResponse();
    if (this.delayMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, this.delayMs));
    if (url.includes("/docx/v1/documents/doc-test/blocks")) {
      if (this.missingDocument) {
        this.send(response, 404, { code: 1770002 });
        return;
      }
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
      if (this.missingDocument) {
        this.send(response, 404, { code: 1770002 });
        return;
      }
      this.send(response, 200, {
        code: 0,
        data: { document: { document_id: "doc-test", revision_id: this.documentRevision, title: this.documentTitle } },
      });
      return;
    }
    if (url.includes("/bitable/v1/apps/app-test/tables/table-test/records/record-test")) {
      if (this.missingRecord) {
        this.send(response, 404, { code: 1254040 });
        return;
      }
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
    this.send(response, 404, { code: 404 });
  }

  private send(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  }
}

interface SeedFacts {
  readonly taskId: string;
  readonly bindingId: string;
  readonly batchId: string;
  readonly editorId: string;
}

function databaseUrl(): string {
  const ambient = process.env.DATABASE_URL?.trim();
  if (ambient) return ambient;
  const raw = readFileSync(resolve(__dirname, "../../../../../mediahub/.env"), "utf8");
  const line = raw
    .split(/\r?\n/u)
    .find((candidate) => candidate.trimStart().startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL is required for the real PostgreSQL suite");
  return line.slice(line.indexOf("=") + 1).trim().replace(/^(['"])(.*)\1$/u, "$2");
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

function quoteDatabase(database: string): string {
  if (!/^task_sync_reconciliation_[0-9a-f]+$/u.test(database)) {
    throw new Error("Unsafe reconciliation database name");
  }
  return `"${database}"`;
}

describe("TaskSync reconciliation producer (real PostgreSQL + typed local HTTP)", () => {
  jest.setTimeout(120_000);
  const suite = randomUUID().slice(0, 8);
  let moduleRef: TestingModule;
  let admin: DataSource;
  let dataSource: DataSource;
  let commandPort: TaskSyncTaskCommandPort;
  let protocol: ObservationProtocol;
  let clients: FeishuClients;
  let sequence = 0;
  const database = `task_sync_reconciliation_${randomUUID().replaceAll("-", "")}`;

  function defaultFields(overrides: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> {
    return Object.freeze({
      [MAPPING.title]: [{ text: "Baseline " }, { text: "title" }],
      [MAPPING.deliverableDeadline]: new Date("2030-01-02T03:04:05.000Z").valueOf(),
      [MAPPING.priority]: "中",
      [MAPPING.status]: "待派发",
      [MAPPING.assigneeMemberId]: [],
      ...overrides,
    });
  }

  beforeAll(async () => {
    const baseUrl = databaseUrl();
    admin = new DataSource({ type: "postgres", url: baseUrl, entities: [] });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${quoteDatabase(database)}`);
    const testUrl = databaseUrlFor(baseUrl, database);
    const setup = new DataSource({
      type: "postgres",
      url: testUrl,
      entities: ALL_ENTITIES,
      migrations: AppDataSource.options.migrations,
      synchronize: false,
    });
    await setup.initialize();
    await setup.runMigrations({ transaction: "each" });
    await setup.destroy();
    moduleRef = await createSafeTestingModule({
      imports: [
        TypeOrmModule.forRoot({ type: "postgres", url: testUrl, entities: ALL_ENTITIES }),
        TaskSyncModule,
      ],
    }).compile();
    await moduleRef.init();
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    commandPort = moduleRef.get(TaskSyncTaskCommandPort);
    protocol = new ObservationProtocol();
    const protocolBaseUrl = await protocol.start();
    const auth = new FeishuAuthClient({
      baseUrl: protocolBaseUrl,
      appId: "app",
      appSecret: "secret",
    });
    clients = {
      config: {
        baseUrl: protocolBaseUrl,
        appId: "app",
        appSecret: "secret",
        wikiSpaceId: "space",
        wikiRootNodeToken: "root",
        wikiArchiveNodeToken: "archive",
        knowledgeBitableAppToken: "knowledge",
        knowledgeBitableTableId: "knowledge-table",
        taskBitableAppToken: "app-test",
        taskBitableTableId: "table-test",
      },
      wiki: new FeishuWikiClient({ baseUrl: protocolBaseUrl, auth }),
      docx: new FeishuDocxClient({ baseUrl: protocolBaseUrl, auth }),
      bitable: new FeishuBitableClient({ baseUrl: protocolBaseUrl, auth }),
      drive: new FeishuDriveClient({ baseUrl: protocolBaseUrl, auth }),
      message: new FeishuMessageClient({ baseUrl: protocolBaseUrl, auth }),
    };
  });

  afterAll(async () => {
    if (protocol) await protocol.close();
    if (moduleRef) await moduleRef.close();
    if (admin?.isInitialized) {
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabase(database)} WITH (FORCE)`);
      await admin.destroy();
    }
  });

  async function seed(overrides: {
    readonly title?: string;
    readonly deadline?: string;
    readonly priority?: "urgent" | "high" | "medium" | "low";
    readonly status?: string;
    readonly baseline?: Readonly<Record<string, unknown>>;
    readonly documentId?: string | null;
    readonly bitableAppToken?: string | null;
    readonly bitableTableId?: string | null;
    readonly bitableRecordId?: string | null;
  } = {}): Promise<SeedFacts> {
    sequence += 1;
    const editorId = randomUUID();
    const taskTypeId = randomUUID();
    const taskId = randomUUID();
    const bindingId = randomUUID();
    const snapshotId = randomUUID();
    const batchId = randomUUID();
    const marker = `${suite}-${sequence}`;
    await dataSource.query(
      `INSERT INTO "members" (
        "id","name","studentId","grade","phone","department","baseRole","status",
        "authProvider","passwordHash"
      ) VALUES ($1,$2,$3,'2024',$4,'video','department_head','active','invite_code',NULL)`,
      [editorId, `CMC ERP TEST ${marker}`, `SYNC-${marker}`, `139${String(sequence).padStart(8, "0")}`],
    );
    await dataSource.query(
      `INSERT INTO "im_account_bindings" ("memberId","imChannel","imUserId","isPrimary")
       VALUES ($1,'feishu','ou-editor',true)
       ON CONFLICT ("imChannel","imUserId") DO UPDATE SET "memberId"=EXCLUDED."memberId"`,
      [editorId],
    );
    await dataSource.query(
      `INSERT INTO "task_types" ("id","code","displayName","deliveryReviewMode")
       VALUES ($1,$2,'Sync Test','department_head_only')`,
      [taskTypeId, `sync-${marker}`],
    );
    await dataSource.query(
      `INSERT INTO "tasks" (
        "id","taskNo","title","taskTypeId","shootStartAt","shootLocation","deliverableType",
        "deliverableDeadline","priority","sourceChannel","createdByMemberId","status"
      ) VALUES ($1,$2,$3,$4,clock_timestamp(),'test','document',$5,$6,'web_manual',$7,$8)`,
      [
        taskId,
        `TASK-${marker}`,
        overrides.title ?? "Baseline title",
        taskTypeId,
        overrides.deadline ?? "2030-01-02T03:04:05.000Z",
        overrides.priority ?? "medium",
        editorId,
        overrides.status ?? "pending_dispatch",
      ],
    );
    await dataSource.query(
      `INSERT INTO "sync_batches" ("id","requestKey","source","scope","scopeTaskId","status")
       VALUES ($1,$2,'manual','task',$3,'processing')`,
      [batchId, `manual:${marker}`, taskId],
    );
    await dataSource.query(
      `INSERT INTO "task_sync_bindings" (
        "id","taskId","documentId","bitableAppToken","bitableTableId","bitableRecordId"
      ) VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        bindingId,
        taskId,
        overrides.documentId === undefined ? "doc-test" : overrides.documentId,
        overrides.bitableAppToken === undefined ? "app-test" : overrides.bitableAppToken,
        overrides.bitableTableId === undefined ? "table-test" : overrides.bitableTableId,
        overrides.bitableRecordId === undefined ? "record-test" : overrides.bitableRecordId,
      ],
    );
    const baseline = {
      title: "Baseline title",
      deliverableDeadline: "2030-01-02T03:04:05.000Z",
      priority: "medium",
      status: "pending_dispatch",
      assigneeMemberId: null,
      documentBody: "Baseline body",
      ...overrides.baseline,
    };
    const body = typeof baseline.documentBody === "string" ? baseline.documentBody : null;
    await dataSource.query(
      `INSERT INTO "sync_snapshots" (
        "id","bindingId","generation","normalizedFields","documentBodySnapshot","bodySha256",
        "erpVersion","documentRevision","bitableFingerprint"
      ) VALUES ($1,$2,1,$3::jsonb,$4,$5,0,7,$6)`,
      [
        snapshotId,
        bindingId,
        JSON.stringify({ schemaVersion: 1, fields: baseline }),
        body,
        body === null ? null : createHash("sha256").update(body).digest("hex"),
        "a".repeat(64),
      ],
    );
    await dataSource.query(
      `UPDATE "task_sync_bindings" SET "currentSnapshotId"=$2,"currentGeneration"=1 WHERE "id"=$1`,
      [bindingId, snapshotId],
    );
    return { taskId, bindingId, batchId, editorId };
  }

  function observationService(): TaskSyncObservationService {
    return new TaskSyncObservationService(dataSource, { getClients: () => clients }, MAPPING);
  }

  function input(facts: SeedFacts): ReconcileBindingInput {
    return { bindingId: facts.bindingId, batchId: facts.batchId, source: "system", scope: "full" };
  }

  function service(
    observations: TaskSyncObservationService = observationService(),
    enqueue: TaskSyncOutboxEnqueuePort = { enqueue: async () => undefined },
  ): TaskSyncService {
    return new TaskSyncService(dataSource, observations, commandPort, enqueue, MAPPING);
  }

  it("requires an exact nonblank unique physical Bitable field mapping", () => {
    expect(requireTaskSyncBitableFieldMapping(MAPPING)).toEqual(MAPPING);
    expect(() => requireTaskSyncBitableFieldMapping({ ...MAPPING, status: " " })).toThrow("mapping");
    expect(() => requireTaskSyncBitableFieldMapping({ ...MAPPING, status: MAPPING.priority })).toThrow("mapping");
    expect(() => requireTaskSyncBitableFieldMapping({ ...MAPPING, extra: "forbidden" })).toThrow("mapping");
    expect(encodeTaskSyncBitablePriority("urgent")).toBe("紧急");
    expect(encodeTaskSyncBitableStatus("reworking")).toBe("返工中");
    const prototypeMapping = requireTaskSyncBitableFieldMapping({ ...MAPPING, title: "__proto__" });
    expect(Object.hasOwn(prototypeMapping, "title")).toBe(true);
  });

  it("observes immutable normalized ERP Docx and Bitable facts over typed clients", async () => {
    const facts = await seed();
    protocol.reset(defaultFields());
    const observed = await observationService().observe(facts.bindingId, new AbortController().signal);
    expect(observed.erp.fields).toMatchObject({ title: "Baseline title", priority: "medium" });
    expect(observed.document.fields).toEqual({ title: "Baseline title", documentBody: "Baseline body" });
    expect(observed.bitable.fields).toMatchObject({ status: "pending_dispatch", assigneeMemberId: null });
    expect(observed.documentRevision).toBe(7);
    expect(observed.bitableFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof observed.taskUpdatedAtMs).toBe("number");
    const taskUpdatedAtMs = observed.taskUpdatedAtMs;
    expect(Object.isFrozen(observed)).toBe(true);
    expect(Object.isFrozen(observed.erp)).toBe(true);
    expect(Object.isFrozen(observed.erp.fields)).toBe(true);
    expect(Object.isFrozen(observed.document)).toBe(true);
    expect(Object.isFrozen(observed.document.fields)).toBe(true);
    expect(Object.isFrozen(observed.bitable)).toBe(true);
    expect(Object.isFrozen(observed.bitable.fields)).toBe(true);
    expect(Reflect.set(observed, "taskUpdatedAtMs", 0)).toBe(false);
    expect(Reflect.set(observed.document.fields, "title", "mutated")).toBe(false);
    expect(Reflect.set(observed.bitable.fields, "status", "completed")).toBe(false);
    expect(observed.taskUpdatedAtMs).toBe(taskUpdatedAtMs);
    expect(observed.document.fields.title).toBe("Baseline title");
    expect(observed.bitable.fields.status).toBe("pending_dispatch");
    expect(Object.hasOwn(observed, "taskUpdatedAt")).toBe(false);
  });

  it("requests automatic Bitable fields and retains lastModifiedBy.openId", async () => {
    const facts = await seed();
    protocol.reset(defaultFields());
    const observed = await observationService().observe(facts.bindingId, new AbortController().signal);
    expect(observed.bitableEditorOpenId).toBe("ou-editor");
    expect(protocol.requests).toContainEqual({
      method: "GET",
      url: "/open-apis/bitable/v1/apps/app-test/tables/table-test/records/record-test?user_id_type=open_id&automatic_fields=true",
    });
  });

  it("propagates AbortSignal through concurrent Docx and Bitable reads", async () => {
    const facts = await seed();
    protocol.reset(defaultFields());
    protocol.delayMs = 150;
    const controller = new AbortController();
    const pending = observationService().observe(facts.bindingId, controller.signal);
    setTimeout(() => controller.abort(), 25);
    await expect(pending).rejects.toMatchObject({ kind: "aborted" });
  });

  it("finishes every external GET before the producer opens its transaction", async () => {
    const facts = await seed({ title: "ERP changed" });
    protocol.reset(defaultFields());
    let completedAtTransactionStart: readonly RecordedRequest[] | null = null;
    const subscriber: EntitySubscriberInterface = {
      beforeTransactionStart: () => {
        if (completedAtTransactionStart === null) {
          completedAtTransactionStart = [...protocol.completedRequests];
        }
      },
    };
    dataSource.subscribers.push(subscriber);
    try {
      await service().reconcileBinding(input(facts));
    } finally {
      dataSource.subscribers.splice(dataSource.subscribers.indexOf(subscriber), 1);
    }
    expect(completedAtTransactionStart).not.toBeNull();
    const completedGets = (completedAtTransactionStart ?? []).filter(
      ({ method }) => method === "GET",
    );
    expect(completedGets.some(({ url }) => url.includes("/docx/"))).toBe(true);
    expect(completedGets.some(({ url }) => url.includes("/bitable/"))).toBe(true);
    expect(completedGets).toEqual(
      protocol.completedRequests.filter(({ method }) => method === "GET"),
    );
  });

  it("re-observes after locked Binding and Task revalidation detects stale facts", async () => {
    const facts = await seed();
    protocol.reset(defaultFields());
    const real = observationService();
    let calls = 0;
    const wrapper = Object.create(real) as TaskSyncObservationService;
    wrapper.observe = async (bindingId: string, signal: AbortSignal): Promise<TaskSyncObservation> => {
      calls += 1;
      const observed = await real.observe(bindingId, signal);
      if (calls === 1) await dataSource.query(`UPDATE "tasks" SET "updatedAt"=clock_timestamp()+interval '1 second' WHERE "id"=$1`, [facts.taskId]);
      return observed;
    };
    await service(wrapper).reconcileBinding(input(facts));
    expect(calls).toBe(2);
    expect(await dataSource.query(`SELECT count(*)::integer AS count FROM "sync_runs" WHERE "batchId"=$1`, [facts.batchId]))
      .toEqual([{ count: 1 }]);
  });

  it("allocates MAX(snapshot.generation)+1 instead of currentGeneration+1", async () => {
    const facts = await seed();
    protocol.reset(defaultFields());
    await dataSource.query(
      `INSERT INTO "sync_snapshots" ("bindingId","generation","normalizedFields","documentBodySnapshot","bodySha256","erpVersion","documentRevision","bitableFingerprint")
       SELECT "bindingId",5,"normalizedFields","documentBodySnapshot","bodySha256","erpVersion","documentRevision","bitableFingerprint"
       FROM "sync_snapshots" WHERE "bindingId"=$1 AND "generation"=1`,
      [facts.bindingId],
    );
    const result = await service().reconcileBinding(input(facts));
    expect(await dataSource.query(`SELECT "candidateGeneration" FROM "sync_runs" WHERE "id"=$1`, [result.runId]))
      .toEqual([{ candidateGeneration: 6 }]);
  });

  it("collapses concurrent producers to one Run for the same Batch and Binding", async () => {
    const facts = await seed();
    protocol.reset(defaultFields());
    const producer = service();
    const [first, second] = await Promise.all([
      producer.reconcileBinding(input(facts)),
      producer.reconcileBinding(input(facts)),
    ]);
    expect(first.runId).toBe(second.runId);
    expect(await dataSource.query(`SELECT count(*)::integer AS count FROM "sync_runs" WHERE "batchId"=$1`, [facts.batchId]))
      .toEqual([{ count: 1 }]);
  });

  it("persists an accepted ERP change as a candidate and physical Bitable patch", async () => {
    const facts = await seed({
      title: "ERP changed",
      deadline: "2032-03-04T05:06:07.000Z",
      priority: "high",
    });
    protocol.reset(defaultFields());
    const result = await service().reconcileBinding(input(facts));
    const rows = await dataSource.query(
      `SELECT snapshot."normalizedFields", outbox."desiredPatch", outbox."status"::text
       FROM "sync_runs" run JOIN "sync_snapshots" snapshot ON snapshot."id"=run."candidateSnapshotId"
       JOIN "sync_outbox" outbox ON outbox."runId"=run."id" WHERE run."id"=$1`,
      [result.runId],
    );
    expect(rows[0].normalizedFields.fields.title).toBe("ERP changed");
    expect(rows[0].desiredPatch).toMatchObject({
      kind: "bitable_fields",
      fields: {
        [MAPPING.title]: "ERP changed",
        [MAPPING.deliverableDeadline]: new Date("2032-03-04T05:06:07.000Z").valueOf(),
        [MAPPING.priority]: "高",
      },
    });
    expect(Object.hasOwn(rows[0].desiredPatch.fields, "__proto__")).toBe(true);
    expect(rows[0].status).toBe("pending");
    expect(protocol.requests.some(({ url }) => url.includes("/docx/"))).toBe(true);
    expect(protocol.requests.some(({ url }) => url.includes("/bitable/"))).toBe(true);
  });

  it("naturally converges equal ERP and Bitable changes without an Outbox", async () => {
    const facts = await seed({ priority: "high" });
    protocol.reset(defaultFields({ [MAPPING.priority]: "高" }));
    const result = await service().reconcileBinding(input(facts));
    expect(await dataSource.query(`SELECT count(*)::integer AS count FROM "sync_outbox" WHERE "runId"=$1`, [result.runId]))
      .toEqual([{ count: 0 }]);
    expect(await dataSource.query(`SELECT "normalizedFields"->'fields'->>'priority' AS priority FROM "sync_snapshots" WHERE "id"=(SELECT "candidateSnapshotId" FROM "sync_runs" WHERE "id"=$1)`, [result.runId]))
      .toEqual([{ priority: "high" }]);

    const scoped = await seed({
      title: "ERP document-only change",
      bitableAppToken: null,
      bitableTableId: null,
      bitableRecordId: null,
    });
    protocol.reset(defaultFields());
    protocol.documentBody = "Document-only body";
    const scopedResult = await service().reconcileBinding({ ...input(scoped), scope: "document" });
    expect(await dataSource.query(`SELECT count(*)::integer AS count FROM "sync_outbox" WHERE "runId"=$1`, [scopedResult.runId]))
      .toEqual([{ count: 0 }]);
    expect(await dataSource.query(
      `SELECT "normalizedFields"->'fields'->>'documentBody' AS body
       FROM "sync_snapshots" WHERE "id"=(SELECT "candidateSnapshotId" FROM "sync_runs" WHERE "id"=$1)`,
      [scopedResult.runId],
    )).toEqual([{ body: "Document-only body" }]);
    expect(await dataSource.query(
      `SELECT "bitableAppToken","bitableTableId","bitableRecordId"
       FROM "task_sync_bindings" WHERE "id"=$1`,
      [scoped.bindingId],
    )).toEqual([{ bitableAppToken: null, bitableTableId: null, bitableRecordId: null }]);
    expect(protocol.requests.some(({ url }) => url.includes("/docx/"))).toBe(true);
    expect(protocol.requests.some(({ url }) => url.includes("/bitable/"))).toBe(false);
  });

  it("freezes divergent three-way values as a conflict and retains the baseline candidate", async () => {
    const facts = await seed({ priority: "high" });
    protocol.reset(defaultFields({ [MAPPING.priority]: "紧急" }));
    const result = await service().reconcileBinding(input(facts));
    expect(await dataSource.query(
      `SELECT "fieldName","erpValue","bitableValue" FROM "sync_conflicts" WHERE "runId"=$1`,
      [result.runId],
    )).toEqual([{ fieldName: "priority", erpValue: "high", bitableValue: "urgent" }]);
    expect(await dataSource.query(
      `SELECT "attemptedCount","conflictCount","failedCount" FROM "sync_runs" WHERE "id"=$1`,
      [result.runId],
    )).toEqual([{ attemptedCount: 1, conflictCount: 1, failedCount: 0 }]);
    expect(await dataSource.query(
      `SELECT "fieldName","type"::text,"status"::text FROM "sync_incidents" WHERE "runId"=$1`,
      [result.runId],
    )).toEqual([{ fieldName: "priority", type: "conflict", status: "open" }]);
    expect(await dataSource.query(
      `SELECT "status"::text FROM "task_sync_bindings" WHERE "id"=$1`,
      [facts.bindingId],
    )).toEqual([{ status: "conflicted" }]);

    const secondBatchId = randomUUID();
    await dataSource.query(
      `INSERT INTO "sync_batches" ("id","requestKey","source","scope","scopeTaskId","status")
       VALUES ($1,$2,'manual','task',$3,'processing')`,
      [secondBatchId, `manual:${suite}-${sequence}-conflict-second`, facts.taskId],
    );
    await dataSource.query(
      `UPDATE "task_sync_bindings" SET "documentVersion"=1 WHERE "id"=$1`,
      [facts.bindingId],
    );
    const changedDeadline = new Date("2031-02-03T04:05:06.000Z");
    protocol.reset(defaultFields({
      [MAPPING.priority]: "紧急",
      [MAPPING.deliverableDeadline]: changedDeadline.valueOf(),
    }));

    const second = await service().reconcileBinding({ ...input(facts), batchId: secondBatchId });

    expect(second.runId).not.toBe(result.runId);
    expect(await dataSource.query(
      `SELECT count(*)::integer AS count FROM "sync_conflicts" WHERE "bindingId"=$1`,
      [facts.bindingId],
    )).toEqual([{ count: 1 }]);
    expect(await dataSource.query(
      `SELECT count(*)::integer AS count FROM "sync_incidents" WHERE "bindingId"=$1`,
      [facts.bindingId],
    )).toEqual([{ count: 1 }]);
    expect(await dataSource.query(
      `SELECT "deliverableDeadline" FROM "tasks" WHERE "id"=$1`,
      [facts.taskId],
    )).toEqual([{ deliverableDeadline: changedDeadline }]);
  });

  it("routes a supported inbound Bitable deadline edit through the real Task command port", async () => {
    const facts = await seed({ documentId: null });
    protocol.reset(defaultFields({
      [MAPPING.deliverableDeadline]: new Date("2031-02-03T04:05:06.000Z").valueOf(),
    }));
    const result = await service().reconcileBinding({ ...input(facts), scope: "bitable" });
    expect(await dataSource.query(`SELECT "deliverableDeadline" FROM "tasks" WHERE "id"=$1`, [facts.taskId]))
      .toEqual([{ deliverableDeadline: new Date("2031-02-03T04:05:06.000Z") }]);
    expect(await dataSource.query(`SELECT count(*)::integer AS count FROM "sync_outbox" WHERE "runId"=$1`, [result.runId]))
      .toEqual([{ count: 0 }]);
    expect(await dataSource.query(
      `SELECT "normalizedFields"->'fields'->>'deliverableDeadline' AS deadline
       FROM "sync_snapshots" WHERE "id"=(SELECT "candidateSnapshotId" FROM "sync_runs" WHERE "id"=$1)`,
      [result.runId],
    )).toEqual([{ deadline: "2031-02-03T04:05:06.000Z" }]);
    expect(protocol.requests.some(({ url }) => url.includes("/docx/"))).toBe(false);
    expect(protocol.requests.some(({ url }) => url.includes("/bitable/"))).toBe(true);
  });

  it("rejects a context-incomplete status command and creates a durable incident", async () => {
    const facts = await seed();
    protocol.reset(defaultFields({
      [MAPPING.status]: "已取消",
      [MAPPING.assigneeMemberId]: [{ id: "ou-editor", name: "Editor" }],
    }));
    const result = await service().reconcileBinding(input(facts));
    expect(await dataSource.query(`SELECT "status"::text FROM "tasks" WHERE "id"=$1`, [facts.taskId]))
      .toEqual([{ status: "pending_dispatch" }]);
    expect(await dataSource.query(`SELECT "fieldName","status"::text FROM "sync_incidents" WHERE "runId"=$1 ORDER BY "fieldName"`, [result.runId]))
      .toEqual([
        { fieldName: "assigneeMemberId", status: "open" },
        { fieldName: "status", status: "open" },
      ]);
    expect(await dataSource.query(
      `SELECT "attemptedCount","failedCount","conflictCount" FROM "sync_runs" WHERE "id"=$1`,
      [result.runId],
    )).toEqual([{ attemptedCount: 2, failedCount: 2, conflictCount: 0 }]);
    const first = await dataSource.query(
      `SELECT "id","lastSeenAt","incidentKey" FROM "sync_incidents"
       WHERE "bindingId"=$1 AND "fieldName"='status'`,
      [facts.bindingId],
    );
    expect(first).toHaveLength(1);
    await dataSource.query(`SELECT pg_sleep(0.01)`);
    const secondBatchId = randomUUID();
    await dataSource.query(
      `INSERT INTO "sync_batches" ("id","requestKey","source","scope","scopeTaskId","status")
       VALUES ($1,$2,'manual','task',$3,'processing')`,
      [secondBatchId, `manual:${suite}-${sequence}-second`, facts.taskId],
    );

    await service().reconcileBinding({ ...input(facts), batchId: secondBatchId });

    const second = await dataSource.query(
      `SELECT "id","lastSeenAt","incidentKey" FROM "sync_incidents"
       WHERE "bindingId"=$1 AND "fieldName"='status'`,
      [facts.bindingId],
    );
    expect(second).toHaveLength(1);
    expect(second[0].id).toBe(first[0].id);
    expect(second[0].incidentKey).toBe(`reconcile/${facts.bindingId}/status`);
    expect(new Date(second[0].lastSeenAt).valueOf()).toBeGreaterThan(
      new Date(first[0].lastSeenAt).valueOf(),
    );
  });

  it("rolls candidate Run incident conflict command and Outbox facts back atomically", async () => {
    const facts = await seed({ title: "ERP changed", priority: "high" });
    const triggerName = `block_${suite}_${sequence}`;
    protocol.reset(defaultFields({
      [MAPPING.deliverableDeadline]: new Date("2031-02-03T04:05:06.000Z").valueOf(),
      [MAPPING.priority]: encodeTaskSyncBitablePriority("urgent"),
      [MAPPING.status]: encodeTaskSyncBitableStatus("cancelled"),
    }));
    await dataSource.query(
      `CREATE FUNCTION "${triggerName}"() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM "tasks" AS task
           JOIN "task_sync_bindings" AS binding ON binding."taskId"=task."id"
           WHERE binding."id"=NEW."bindingId"
             AND task."deliverableDeadline"='2031-02-03T04:05:06.000Z'::timestamptz
         ) THEN RAISE EXCEPTION 'rollback probe missing inbound command'; END IF;
         IF NOT EXISTS (
           SELECT 1 FROM "sync_runs" AS run
           JOIN "sync_snapshots" AS snapshot ON snapshot."id"=run."candidateSnapshotId"
           WHERE run."id"=NEW."runId" AND snapshot."generation"=2
         ) THEN RAISE EXCEPTION 'rollback probe missing candidate or run'; END IF;
         IF NOT EXISTS (
           SELECT 1 FROM "sync_conflicts"
           WHERE "runId"=NEW."runId" AND "fieldName"='priority'
         ) THEN RAISE EXCEPTION 'rollback probe missing priority conflict'; END IF;
         IF (
           SELECT count(*) FROM "sync_incidents"
           WHERE "runId"=NEW."runId" AND "fieldName" IN ('priority','status')
         ) <> 2 THEN RAISE EXCEPTION 'rollback probe missing incidents'; END IF;
         RAISE EXCEPTION 'late rollback probe';
         RETURN NEW;
       END $$`,
    );
    await dataSource.query(
      `CREATE TRIGGER "${triggerName}" AFTER INSERT ON "sync_outbox" FOR EACH ROW EXECUTE FUNCTION "${triggerName}"()`,
    );
    const observer = dataSource.createQueryRunner();
    await observer.connect();
    const initialTask = await observer.query(
      `SELECT "deliverableDeadline","updatedAt" FROM "tasks" WHERE "id"=$1`,
      [facts.taskId],
    );
    try {
      await expect(service().reconcileBinding(input(facts))).rejects.toThrow("late rollback probe");
      expect(await observer.query(
        `SELECT "deliverableDeadline","updatedAt" FROM "tasks" WHERE "id"=$1`,
        [facts.taskId],
      )).toEqual(initialTask);
      expect(await observer.query(
        `SELECT count(*)::integer AS count FROM "sync_runs" WHERE "batchId"=$1`,
        [facts.batchId],
      )).toEqual([{ count: 0 }]);
      expect(await observer.query(
        `SELECT count(*)::integer AS count FROM "sync_snapshots" WHERE "bindingId"=$1`,
        [facts.bindingId],
      )).toEqual([{ count: 1 }]);
      for (const table of ["sync_conflicts", "sync_incidents", "sync_outbox"] as const) {
        expect(await observer.query(
          `SELECT count(*)::integer AS count FROM "${table}" WHERE "bindingId"=$1`,
          [facts.bindingId],
        )).toEqual([{ count: 0 }]);
      }
      expect(await observer.query(
        `SELECT count(*)::integer AS count FROM "task_state_logs" WHERE "taskId"=$1`,
        [facts.taskId],
      )).toEqual([{ count: 0 }]);
      expect(await observer.query(
        `SELECT count(*)::integer AS count FROM "bot_action_logs" WHERE "targetEntityId"=$1`,
        [facts.taskId],
      )).toEqual([{ count: 0 }]);
    } finally {
      await dataSource.query(`DROP TRIGGER IF EXISTS "${triggerName}" ON "sync_outbox"`);
      await dataSource.query(`DROP FUNCTION IF EXISTS "${triggerName}"()`);
      await observer.release();
    }
  });

  it("enqueues only after the committed Outbox is visible on another connection", async () => {
    const facts = await seed({ title: "ERP changed" });
    protocol.reset(defaultFields());
    const visible: boolean[] = [];
    const wakeups: TaskSyncOutboxWakeup[] = [];
    const enqueue: TaskSyncOutboxEnqueuePort = {
      enqueue: async (wakeup) => {
        wakeups.push(wakeup);
        const rows = await dataSource.query(`SELECT count(*)::integer AS count FROM "sync_outbox" WHERE "id"=$1`, [wakeup.outboxId]);
        visible.push(rows[0].count === 1);
      },
    };
    await service(observationService(), enqueue).reconcileBinding(input(facts));
    expect(wakeups).toHaveLength(1);
    expect(visible).toEqual([true]);
  });

  it("counts and incidents missing document record and Binding without a success Run", async () => {
    const document = await seed();
    protocol.reset(defaultFields());
    protocol.missingDocument = true;
    await expect(service().reconcileBinding(input(document))).rejects.toMatchObject({ code: "missing_document" });
    const oldSeenAt = new Date("2000-01-01T00:00:00.000Z");
    await dataSource.query(
      `UPDATE "sync_incidents"
       SET "firstSeenAt"=$2,"lastSeenAt"=$2,"updatedAt"=$2
       WHERE "batchId"=$1`,
      [document.batchId, oldSeenAt],
    );
    await expect(service().reconcileBinding(input(document))).rejects.toMatchObject({ code: "missing_document" });
    const captureDocumentFailure = async (): Promise<string> => {
      try {
        await service().reconcileBinding(input(document));
        return "resolved";
      } catch (error: unknown) {
        if (error instanceof TaskSyncObservationError) return error.code;
        throw error;
      }
    };
    expect(await Promise.all([captureDocumentFailure(), captureDocumentFailure()]))
      .toEqual(["missing_document", "missing_document"]);
    const record = await seed();
    protocol.reset(defaultFields());
    protocol.missingRecord = true;
    await expect(service().reconcileBinding(input(record))).rejects.toMatchObject({ code: "missing_bitable_record" });
    protocol.reset(defaultFields());
    const missing = { bindingId: randomUUID(), batchId: (await seed()).batchId, source: "system", scope: "full" } as const;
    await expect(service().reconcileBinding(missing)).rejects.toBeInstanceOf(TaskSyncObservationError);
    expect(await dataSource.query(
      `SELECT "orphanDocumentsCount","missingBitableRecordsCount" FROM "sync_batches" WHERE "id" IN ($1,$2) ORDER BY "id"`,
      [document.batchId, record.batchId],
    )).toEqual(expect.arrayContaining([
      { orphanDocumentsCount: 1, missingBitableRecordsCount: 0 },
      { orphanDocumentsCount: 0, missingBitableRecordsCount: 1 },
    ]));
    expect(await dataSource.query(`SELECT "missingBindingsCount" FROM "sync_batches" WHERE "id"=$1`, [missing.batchId]))
      .toEqual([{ missingBindingsCount: 1 }]);
    expect(await dataSource.query(
      `SELECT "type"::text,"bindingId","runId","status"::text,"firstSeenAt","lastSeenAt","updatedAt"
       FROM "sync_incidents" WHERE "batchId"=$1`,
      [document.batchId],
    )).toEqual([{
      type: "missing_document",
      bindingId: document.bindingId,
      runId: null,
      status: "open",
      firstSeenAt: oldSeenAt,
      lastSeenAt: expect.any(Date),
      updatedAt: expect.any(Date),
    }]);
    const documentIncident = await dataSource.query(
      `SELECT "lastSeenAt","updatedAt" FROM "sync_incidents" WHERE "batchId"=$1`,
      [document.batchId],
    );
    expect(documentIncident[0].lastSeenAt.valueOf()).toBeGreaterThan(oldSeenAt.valueOf());
    expect(documentIncident[0].updatedAt).toEqual(documentIncident[0].lastSeenAt);
    expect(await dataSource.query(
      `SELECT "type"::text,"bindingId","runId","status"::text FROM "sync_incidents" WHERE "batchId"=$1`,
      [record.batchId],
    )).toEqual([{ type: "missing_bitable_record", bindingId: record.bindingId, runId: null, status: "open" }]);
    expect(await dataSource.query(
      `SELECT "type"::text,"bindingId","runId","status"::text FROM "sync_incidents" WHERE "batchId"=$1`,
      [missing.batchId],
    )).toEqual([{ type: "system_failure", bindingId: null, runId: null, status: "open" }]);
    expect(await dataSource.query(`SELECT count(*)::integer AS count FROM "sync_runs" WHERE "batchId" IN ($1,$2,$3)`, [document.batchId, record.batchId, missing.batchId]))
      .toEqual([{ count: 0 }]);
  });
});
