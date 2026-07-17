import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { FeishuAuthClient } from "../src/modules/integrations/feishu/feishu-auth.client";
import { FeishuBitableClient } from "../src/modules/integrations/feishu/feishu-bitable.client";
import { FeishuDocxClient } from "../src/modules/integrations/feishu/feishu-docx.client";
import { FeishuDriveClient } from "../src/modules/integrations/feishu/feishu-drive.client";
import { FeishuMessageClient } from "../src/modules/integrations/feishu/feishu-message.client";
import type { FeishuClients } from "../src/modules/integrations/feishu/feishu.module";
import { FeishuWikiClient } from "../src/modules/integrations/feishu/feishu-wiki.client";
import type { TaskSyncOutboxExecutionClaim } from "../src/modules/task-sync/task-sync-outbox-contracts";
import {
  requireTaskSyncFeishuDesiredPatch,
  taskSyncBitableFieldsFingerprint,
  taskSyncProviderClientToken,
} from "../src/modules/task-sync/task-sync-feishu.contracts";
import {
  TaskSyncFeishuExecutor,
  type TaskSyncBindingIdentity,
  type TaskSyncBindingIdentitySource,
} from "../src/modules/task-sync/task-sync-feishu.executor";

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly authorization?: string;
  readonly body: unknown;
}

type FailureMode =
  | { readonly kind: "status"; readonly status: number }
  | { readonly kind: "invalid_json" }
  | { readonly kind: "delay"; readonly milliseconds: number };

async function readRequest(request: IncomingMessage): Promise<RecordedRequest> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString("utf8");
  return {
    method: request.method ?? "",
    url: request.url ?? "",
    authorization: request.headers.authorization,
    body: raw.length === 0 ? undefined : (JSON.parse(raw) as unknown),
  };
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", connection: "close" });
  response.end(JSON.stringify(body));
}

class FeishuExecutorProtocolServer {
  readonly requests: RecordedRequest[] = [];
  documentRevision = 7;
  documentLines = ["old"];
  bitableFields: Readonly<Record<string, unknown>> = { Status: "old" };
  wikiParent = "wikcn-work";
  effectCount = 0;
  tokenCount = 0;
  refreshOnce = false;
  disconnectAfterDocumentCreate = false;
  disconnectAfterDocumentDelete = false;
  disconnectAfterBitableUpdate = false;
  disconnectAfterWikiMove = false;
  bitableReadRecordId = "rec-task";
  bitableUpdateRecordId = "rec-task";
  ignoreBitableUpdate = false;
  bitableUpdateResponseReflectsRequest = false;
  wikiLookupNodeToken = "wikcn-task";
  wikiMoveResponseNodeToken = "wikcn-task";
  wikiMoveResponseSpaceId = "space-test";
  wikiMoveResponseParent = "wikcn-archive";
  wikiMovePersists = true;
  nextFailure?: FailureMode;

  private readonly documentHistory = new Map<number, readonly string[]>([[7, ["old"]]]);
  private readonly documentPhaseReceipts = new Map<string, {
    readonly signature: string;
    readonly revision: number;
  }>();

  private firstError?: unknown;
  private readonly server = createServer(async (request, response) => {
    try {
      const recorded = await readRequest(request);
      this.requests.push(recorded);
      const url = new URL(recorded.url, "http://protocol.local");
      if (url.pathname.endsWith("/auth/v3/tenant_access_token/internal")) {
        this.tokenCount += 1;
        sendJson(response, 200, {
          code: 0,
          tenant_access_token: `tenant-${this.tokenCount}`,
          expire: 7200,
        });
        return;
      }
      if (this.refreshOnce && recorded.authorization === "Bearer tenant-1") {
        this.refreshOnce = false;
        sendJson(response, 401, { code: 99991663, msg: "expired" });
        return;
      }
      const failure = this.nextFailure;
      if (failure) {
        this.nextFailure = undefined;
        if (failure.kind === "status") {
          sendJson(response, failure.status, { code: failure.status, msg: "forced" });
          return;
        }
        if (failure.kind === "invalid_json") {
          response.writeHead(200, { "content-type": "application/json", connection: "close" });
          response.end("not-json");
          return;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, failure.milliseconds));
      }
      await this.route(recorded, url, response);
    } catch (error) {
      this.firstError ??= error;
      if (!response.headersSent) sendJson(response, 500, { code: 50000 });
      else response.destroy();
    }
  });

  async start(): Promise<URL> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address() as AddressInfo;
    return new URL(`http://127.0.0.1:${address.port}/open-apis/`);
  }

  reset(): void {
    this.requests.length = 0;
    this.documentRevision = 7;
    this.documentLines = ["old"];
    this.bitableFields = { Status: "old" };
    this.wikiParent = "wikcn-work";
    this.effectCount = 0;
    this.tokenCount = 0;
    this.refreshOnce = false;
    this.disconnectAfterDocumentCreate = false;
    this.disconnectAfterDocumentDelete = false;
    this.disconnectAfterBitableUpdate = false;
    this.disconnectAfterWikiMove = false;
    this.bitableReadRecordId = "rec-task";
    this.bitableUpdateRecordId = "rec-task";
    this.ignoreBitableUpdate = false;
    this.bitableUpdateResponseReflectsRequest = false;
    this.wikiLookupNodeToken = "wikcn-task";
    this.wikiMoveResponseNodeToken = "wikcn-task";
    this.wikiMoveResponseSpaceId = "space-test";
    this.wikiMoveResponseParent = "wikcn-archive";
    this.wikiMovePersists = true;
    this.nextFailure = undefined;
    this.firstError = undefined;
    this.documentHistory.clear();
    this.documentHistory.set(7, ["old"]);
    this.documentPhaseReceipts.clear();
  }

  assertHealthy(): void {
    if (this.firstError) throw this.firstError;
  }

  async close(): Promise<void> {
    const closed = new Promise<void>((resolve, reject) =>
      this.server.close((error) => (error ? reject(error) : resolve())),
    );
    this.server.closeIdleConnections();
    await closed;
  }

  private async route(
    request: RecordedRequest,
    url: URL,
    response: ServerResponse,
  ): Promise<void> {
    if (url.pathname.endsWith("/docx/v1/documents/doccn-task")) {
      sendJson(response, 200, {
        code: 0,
        data: { document: { document_id: "doccn-task", revision_id: this.documentRevision, title: "Task" } },
      });
      return;
    }
    if (url.pathname.endsWith("/docx/v1/documents/doccn-task/blocks")) {
      const requestedRevision = Number(url.searchParams.get("document_revision_id"));
      const lines = requestedRevision === this.documentRevision
        ? this.documentLines
        : this.documentHistory.get(requestedRevision);
      if (!lines) {
        sendJson(response, 409, { code: 1770021, msg: "revision unavailable" });
        return;
      }
      const children = lines.map((_line, index) => `blk-${index}`);
      sendJson(response, 200, {
        code: 0,
        data: {
          items: [{
            block_id: "doccn-task",
            block_type: 1,
            parent_id: "",
            children,
            page: { elements: [], style: {} },
          }, ...lines.map((line, index) => ({
            block_id: `blk-${index}`,
            block_type: 2,
            parent_id: "doccn-task",
            text: { elements: [{ text_run: { content: line, text_element_style: {} } }], style: {} },
          }))],
          has_more: false,
        },
      });
      return;
    }
    if (url.pathname.endsWith("/children/batch_delete")) {
      const token = url.searchParams.get("client_token");
      const requestedRevision = Number(url.searchParams.get("document_revision_id"));
      if (!token) throw new Error("missing document delete client_token");
      const signature = `${request.method} ${url.pathname}?document_revision_id=${requestedRevision} ${JSON.stringify(request.body)}`;
      const prior = this.documentPhaseReceipts.get(token);
      if (prior) {
        if (prior.signature !== signature) throw new Error("document delete token request drifted");
        sendJson(response, 200, { code: 0, data: { document_revision_id: prior.revision } });
        return;
      }
      if (requestedRevision !== this.documentRevision) {
        sendJson(response, 409, { code: 1770021, msg: "stale document revision" });
        return;
      }
      this.effectCount += 1;
      this.documentLines = [];
      this.documentRevision += 1;
      this.documentHistory.set(this.documentRevision, []);
      this.documentPhaseReceipts.set(token, { signature, revision: this.documentRevision });
      if (this.disconnectAfterDocumentDelete) {
        this.disconnectAfterDocumentDelete = false;
        response.destroy();
        return;
      }
      sendJson(response, 200, { code: 0, data: { document_revision_id: this.documentRevision } });
      return;
    }
    if (url.pathname.endsWith("/blocks/doccn-task/children")) {
      const token = url.searchParams.get("client_token");
      const requestedRevision = Number(url.searchParams.get("document_revision_id"));
      if (!token) throw new Error("missing document create client_token");
      const signature = `${request.method} ${url.pathname}?document_revision_id=${requestedRevision} ${JSON.stringify(request.body)}`;
      const prior = this.documentPhaseReceipts.get(token);
      if (prior) {
        if (prior.signature !== signature) throw new Error("document create token request drifted");
        sendJson(response, 200, { code: 0, data: { document_revision_id: prior.revision } });
        return;
      }
      if (requestedRevision !== this.documentRevision) {
        sendJson(response, 409, { code: 1770021, msg: "stale document revision" });
        return;
      }
      const body = request.body;
      if (typeof body !== "object" || body === null || !("children" in body) || !Array.isArray(body.children)) {
        throw new Error("invalid document write body");
      }
      this.documentLines = body.children.map((child) => {
        if (typeof child !== "object" || child === null || !("text" in child)) throw new Error("invalid child");
        const text = child.text;
        if (typeof text !== "object" || text === null || !("elements" in text) || !Array.isArray(text.elements)) {
          throw new Error("invalid text child");
        }
        const element = text.elements[0];
        if (typeof element !== "object" || element === null || !("text_run" in element)) throw new Error("invalid run");
        const run = element.text_run;
        if (typeof run !== "object" || run === null || !("content" in run) || typeof run.content !== "string") {
          throw new Error("invalid content");
        }
        return run.content;
      });
      this.effectCount += 1;
      this.documentRevision += 1;
      this.documentHistory.set(this.documentRevision, [...this.documentLines]);
      this.documentPhaseReceipts.set(token, { signature, revision: this.documentRevision });
      if (this.disconnectAfterDocumentCreate) {
        this.disconnectAfterDocumentCreate = false;
        response.destroy();
        return;
      }
      sendJson(response, 200, { code: 0, data: { document_revision_id: this.documentRevision } });
      return;
    }
    if (url.pathname.endsWith("/records/rec-task") && request.method === "GET") {
      sendJson(response, 200, {
        code: 0,
        data: { record: { record_id: this.bitableReadRecordId, fields: this.bitableFields } },
      });
      return;
    }
    if (url.pathname.endsWith("/records/rec-task") && request.method === "PUT") {
      if (typeof request.body !== "object" || request.body === null || !("fields" in request.body)) {
        throw new Error("invalid Bitable write body");
      }
      const fields = request.body.fields;
      if (typeof fields !== "object" || fields === null || Array.isArray(fields)) throw new Error("invalid fields");
      if (!this.ignoreBitableUpdate) {
        this.bitableFields = { ...this.bitableFields, ...fields };
      }
      this.effectCount += 1;
      if (this.disconnectAfterBitableUpdate) {
        this.disconnectAfterBitableUpdate = false;
        response.destroy();
        return;
      }
      sendJson(response, 200, {
        code: 0,
        data: { record: {
          record_id: this.bitableUpdateRecordId,
          fields: this.bitableUpdateResponseReflectsRequest
            ? { ...this.bitableFields, ...fields }
            : this.bitableFields,
        } },
      });
      return;
    }
    if (url.pathname.endsWith("/wiki/v2/spaces/get_node")) {
      sendJson(response, 200, {
        code: 0,
        data: { node: {
          node_token: this.wikiLookupNodeToken,
          obj_token: "doccn-task",
          obj_type: "docx",
          space_id: "space-test",
          parent_node_token: this.wikiParent,
        } },
      });
      return;
    }
    if (url.pathname.endsWith("/wiki/v2/spaces/space-test/nodes/wikcn-task/move")) {
      if (typeof request.body !== "object" || request.body === null || !("target_parent_token" in request.body)) {
        throw new Error("invalid Wiki move body");
      }
      if (this.wikiMovePersists) this.wikiParent = String(request.body.target_parent_token);
      this.effectCount += 1;
      if (this.disconnectAfterWikiMove) {
        this.disconnectAfterWikiMove = false;
        response.destroy();
        return;
      }
      sendJson(response, 200, {
        code: 0,
        data: { node: {
          node_token: this.wikiMoveResponseNodeToken,
          obj_token: "doccn-task",
          obj_type: "docx",
          space_id: this.wikiMoveResponseSpaceId,
          parent_node_token: this.wikiMoveResponseParent,
        } },
      });
      return;
    }
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`);
  }
}

const BASE_IDENTITY: TaskSyncBindingIdentity = Object.freeze({
  bindingId: "11111111-1111-4111-8111-111111111111",
  documentId: "doccn-task",
  wikiNodeToken: "wikcn-task",
  bitableAppToken: "app-task",
  bitableTableId: "tbl-task",
  bitableRecordId: "rec-task",
});

function claim(
  desiredPatch: TaskSyncOutboxExecutionClaim["desiredPatch"],
  target: "document" | "bitable",
  operation: "upsert" | "archive" = "upsert",
): TaskSyncOutboxExecutionClaim {
  return Object.freeze({
    outboxId: "22222222-2222-4222-8222-222222222222",
    bindingId: BASE_IDENTITY.bindingId,
    runId: "33333333-3333-4333-8333-333333333333",
    generation: 2,
    operation,
    payload: operation === "upsert"
      ? { operation, target, changedFields: ["Status"] }
      : { operation, target },
    desiredPatch,
    expectedTargetVersionOrFingerprint: null,
    idempotencyKey: "task-sync:2",
    expectedAttempt: 1,
    fencingToken: "44444444-4444-4444-8444-444444444444",
  });
}

describe("TaskSync Feishu production executor over a real local HTTP server", () => {
  let protocol: FeishuExecutorProtocolServer;
  let baseUrl: URL;

  beforeAll(async () => {
    protocol = new FeishuExecutorProtocolServer();
    baseUrl = await protocol.start();
  });
  beforeEach(() => protocol.reset());
  afterEach(() => protocol.assertHealthy());
  afterAll(async () => protocol.close());

  function wiredClients(timeoutMs = 5_000): FeishuClients {
    const auth = new FeishuAuthClient({
      baseUrl,
      appId: "cli-app",
      appSecret: "secret",
      timeoutMs,
    });
    return {
      config: {
        appId: "cli-app",
        appSecret: "secret",
        baseUrl,
        wikiSpaceId: "space-test",
        taskFolderNodeToken: "wikcn-work",
        bitableAppToken: "app-task",
        bitableTableId: "tbl-task",
      },
      wiki: new FeishuWikiClient({ baseUrl, auth, timeoutMs }),
      docx: new FeishuDocxClient({ baseUrl, auth, timeoutMs }),
      bitable: new FeishuBitableClient({ baseUrl, auth, timeoutMs }),
      drive: new FeishuDriveClient({ baseUrl, auth, timeoutMs }),
      message: new FeishuMessageClient({ baseUrl, auth, timeoutMs }),
    };
  }

  function executor(
    identity: TaskSyncBindingIdentity = BASE_IDENTITY,
    timeoutMs = 5_000,
  ): TaskSyncFeishuExecutor {
    const source: TaskSyncBindingIdentitySource = {
      loadBindingIdentity: async () => identity,
    };
    const clients = wiredClients(timeoutMs);
    return new TaskSyncFeishuExecutor(source, { getClients: () => clients });
  }

  it("accepts only the three closed desired-patch variants", () => {
    expect(requireTaskSyncFeishuDesiredPatch({ kind: "document_text", documentBody: "A", expectedRevision: 0 }))
      .toEqual({ kind: "document_text", documentBody: "A", expectedRevision: 0 });
    const fieldsWithPrototypeName = Object.fromEntries([
      ["Status", "done"],
      ["Owner", [{ openId: "ou-a" }]],
      ["__proto__", "preserved"],
    ]);
    const decoded = requireTaskSyncFeishuDesiredPatch({
      kind: "bitable_fields",
      fields: fieldsWithPrototypeName,
      expectedFingerprint: "a".repeat(64),
    });
    expect(decoded).toMatchObject({ kind: "bitable_fields", fields: { Status: "done" } });
    if (decoded.kind !== "bitable_fields") throw new Error("expected Bitable patch");
    expect(Object.hasOwn(decoded.fields, "__proto__")).toBe(true);
    expect(decoded.fields["__proto__"]).toBe("preserved");
    const owner = decoded.fields.Owner;
    expect(Array.isArray(owner) && owner.length === 1 && Object.isFrozen(owner[0])).toBe(true);
    expect(Object.isFrozen(owner)).toBe(true);
    expect(requireTaskSyncFeishuDesiredPatch({ kind: "archive_wiki_node", archiveParentNodeToken: "wikcn-archive" }))
      .toEqual({ kind: "archive_wiki_node", archiveParentNodeToken: "wikcn-archive" });
  });

  it("fails closed on unknown keys, kinds, missing fields, and wrong field types", () => {
    for (const value of [
      { kind: "document_text", documentBody: "A", expectedRevision: 1, title: "forbidden" },
      { kind: "rich_text", documentBody: "A", expectedRevision: 1 },
      { kind: "document_text", expectedRevision: 1 },
      { kind: "bitable_fields", fields: { Count: Number.NaN }, expectedFingerprint: "a".repeat(64) },
      { kind: "archive_wiki_node", archiveParentNodeToken: 42 },
    ]) expect(() => requireTaskSyncFeishuDesiredPatch(value)).toThrow("desired patch");
  });

  it("derives stable UUIDv4 provider tokens per Outbox phase", () => {
    const first = taskSyncProviderClientToken(claim({}, "document").outboxId, "document:create");
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(taskSyncProviderClientToken(claim({}, "document").outboxId, "document:create")).toBe(first);
    expect(taskSyncProviderClientToken(claim({}, "document").outboxId, "document:delete")).not.toBe(first);
  });

  it("loads only Binding identity and fails before HTTP when a required resource ID is missing", async () => {
    const missing = {
      ...BASE_IDENTITY,
      documentId: null,
      wikiNodeToken: null,
      bitableRecordId: null,
    };
    await expect(executor(missing).execute(claim({
      kind: "document_text", documentBody: "new", expectedRevision: 7,
    }, "document"), new AbortController().signal)).rejects.toThrow("documentId");
    await expect(executor(missing).execute(claim({
      kind: "bitable_fields", fields: { Status: "new" }, expectedFingerprint: "a".repeat(64),
    }, "bitable"), new AbortController().signal)).rejects.toThrow("bitableRecordId");
    await expect(executor(missing).execute(claim({
      kind: "archive_wiki_node", archiveParentNodeToken: "wikcn-archive",
    }, "document", "archive"), new AbortController().signal)).rejects.toThrow("wikiNodeToken");
    const valid = claim({
      kind: "document_text", documentBody: "new", expectedRevision: 7,
    }, "document");
    const mismatchedPayload: TaskSyncOutboxExecutionClaim = {
      ...valid,
      payload: { operation: "archive", target: "document" },
    };
    await expect(executor().execute(mismatchedPayload, new AbortController().signal))
      .rejects.toThrow("operation");
    expect(protocol.requests).toHaveLength(0);
  });

  it("returns the existing document receipt without a second external effect", async () => {
    protocol.documentLines = ["same", "body"];
    await expect(executor().execute(claim({
      kind: "document_text", documentBody: "same\nbody", expectedRevision: 6,
    }, "document"), new AbortController().signal)).resolves.toEqual({
      receipt: { resourceId: "doccn-task", revision: 7 },
    });
    expect(protocol.effectCount).toBe(0);
  });

  it("rejects a document revision conflict without overwriting", async () => {
    await expect(executor().execute(claim({
      kind: "document_text", documentBody: "new", expectedRevision: 6,
    }, "document"), new AbortController().signal)).rejects.toMatchObject({ kind: "conflict" });
    expect(protocol.effectCount).toBe(0);
  });

  it("replaces supported plain document text with exact paths, bodies, auth, and stable tokens", async () => {
    await expect(executor().execute(claim({
      kind: "document_text", documentBody: "new\nbody", expectedRevision: 7,
    }, "document"), new AbortController().signal)).resolves.toEqual({
      receipt: { resourceId: "doccn-task", revision: 9 },
    });
    expect(protocol.requests).toEqual(expect.arrayContaining([
      expect.objectContaining({
        method: "GET",
        url: "/open-apis/docx/v1/documents/doccn-task",
        authorization: "Bearer tenant-1",
      }),
      expect.objectContaining({
        method: "GET",
        url: "/open-apis/docx/v1/documents/doccn-task/blocks?document_revision_id=7",
        authorization: "Bearer tenant-1",
      }),
    ]));
    const writes = protocol.requests.filter((request) => request.method === "DELETE" || request.method === "POST")
      .filter((request) => !request.url.includes("tenant_access_token"));
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({
      method: "DELETE",
      authorization: "Bearer tenant-1",
      body: { start_index: 0, end_index: 1 },
    });
    expect(writes[0].url).toContain(`client_token=${taskSyncProviderClientToken(claim({}, "document").outboxId, "document:delete")}`);
    expect(writes[1].url).toContain(`client_token=${taskSyncProviderClientToken(claim({}, "document").outboxId, "document:create")}`);
    expect(protocol.documentLines).toEqual(["new", "body"]);
  });

  it("returns the existing Bitable receipt when canonical fields already match", async () => {
    protocol.bitableFields = {
      Count: 2,
      Status: "done",
      Owner: [{ id: "ou-a", name: "Display Name", email: "display@example.com", avatar_url: "https://avatar.invalid/a" }],
    };
    const expected = taskSyncBitableFieldsFingerprint({
      Count: 2,
      Status: "done",
      Owner: [{ openId: "ou-a" }],
    });
    await expect(executor().execute(claim({
      kind: "bitable_fields",
      fields: { Status: "done", Count: 2, Owner: [{ openId: "ou-a" }] },
      expectedFingerprint: expected,
    }, "bitable"), new AbortController().signal)).resolves.toEqual({ receipt: { resourceId: "rec-task" } });
    expect(protocol.effectCount).toBe(0);
  });

  it("rejects a Bitable fingerprint conflict without overwriting", async () => {
    await expect(executor().execute(claim({
      kind: "bitable_fields", fields: { Status: "new" }, expectedFingerprint: "a".repeat(64),
    }, "bitable"), new AbortController().signal)).rejects.toMatchObject({ kind: "conflict" });
    expect(protocol.effectCount).toBe(0);
  });

  it("updates Bitable fields with the exact method, path, query, body, and auth", async () => {
    protocol.bitableFields = Object.fromEntries([
      ["Status", "old"],
      ["Untouched", "keep"],
      ["__proto__", "old-prototype-field"],
    ]);
    const expected = taskSyncBitableFieldsFingerprint(protocol.bitableFields);
    const desiredFields = Object.fromEntries([
      ["Status", "new"],
      ["__proto__", "new-prototype-field"],
    ]);
    await expect(executor().execute(claim({
      kind: "bitable_fields", fields: desiredFields, expectedFingerprint: expected,
    }, "bitable"), new AbortController().signal)).resolves.toEqual({ receipt: { resourceId: "rec-task" } });
    expect(protocol.requests).toContainEqual({
      method: "GET",
      url: "/open-apis/bitable/v1/apps/app-task/tables/tbl-task/records/rec-task?user_id_type=open_id&automatic_fields=true",
      authorization: "Bearer tenant-1",
      body: undefined,
    });
    const write = protocol.requests.find((request) => request.method === "PUT");
    expect(write).toEqual({
      method: "PUT",
      url: "/open-apis/bitable/v1/apps/app-task/tables/tbl-task/records/rec-task?ignore_consistency_check=false&user_id_type=open_id",
      authorization: "Bearer tenant-1",
      body: { fields: desiredFields },
    });
    expect(Object.hasOwn(protocol.bitableFields, "__proto__")).toBe(true);
    expect(protocol.bitableFields).toEqual(Object.fromEntries([
      ["Status", "new"],
      ["Untouched", "keep"],
      ["__proto__", "new-prototype-field"],
    ]));

    protocol.reset();
    protocol.bitableReadRecordId = "rec-other";
    await expect(executor().execute(claim({
      kind: "bitable_fields",
      fields: { Status: "new" },
      expectedFingerprint: taskSyncBitableFieldsFingerprint(protocol.bitableFields),
    }, "bitable"), new AbortController().signal)).rejects.toMatchObject({
      kind: "invalid_response", retriable: false,
    });

    protocol.reset();
    protocol.bitableUpdateRecordId = "rec-other";
    await expect(executor().execute(claim({
      kind: "bitable_fields",
      fields: { Status: "new" },
      expectedFingerprint: taskSyncBitableFieldsFingerprint(protocol.bitableFields),
    }, "bitable"), new AbortController().signal)).rejects.toMatchObject({
      kind: "invalid_response", retriable: false,
    });

    protocol.reset();
    protocol.ignoreBitableUpdate = true;
    protocol.bitableUpdateResponseReflectsRequest = true;
    protocol.bitableFields = { Untouched: "keep" };
    await expect(executor().execute(claim({
      kind: "bitable_fields",
      fields: { Status: "new" },
      expectedFingerprint: taskSyncBitableFieldsFingerprint(protocol.bitableFields),
    }, "bitable"), new AbortController().signal)).rejects.toMatchObject({ kind: "conflict" });
  });

  it("returns the existing Wiki archive receipt without moving twice", async () => {
    protocol.wikiParent = "wikcn-archive";
    await expect(executor().execute(claim({
      kind: "archive_wiki_node", archiveParentNodeToken: "wikcn-archive",
    }, "document", "archive"), new AbortController().signal)).resolves.toEqual({
      receipt: { resourceId: "wikcn-task" },
    });
    expect(protocol.effectCount).toBe(0);
  });

  it("moves a Wiki node with the exact verified archive contract", async () => {
    await expect(executor().execute(claim({
      kind: "archive_wiki_node", archiveParentNodeToken: "wikcn-archive",
    }, "document", "archive"), new AbortController().signal)).resolves.toEqual({
      receipt: { resourceId: "wikcn-task" },
    });
    expect(protocol.requests.find((request) => request.method === "POST" && request.url.endsWith("/move")))
      .toEqual({
        method: "POST",
        url: "/open-apis/wiki/v2/spaces/space-test/nodes/wikcn-task/move",
        authorization: "Bearer tenant-1",
        body: { target_parent_token: "wikcn-archive", target_space_id: "space-test" },
      });
    expect(protocol.requests.filter((request) => request.url.includes("/wiki/v2/spaces/get_node")))
      .toEqual(Array.from({ length: 2 }, () => ({
        method: "GET",
        url: "/open-apis/wiki/v2/spaces/get_node?token=wikcn-task",
        authorization: "Bearer tenant-1",
        body: undefined,
      })));
    expect(protocol.wikiParent).toBe("wikcn-archive");

    protocol.reset();
    protocol.wikiLookupNodeToken = "wikcn-other";
    await expect(executor().execute(claim({
      kind: "archive_wiki_node", archiveParentNodeToken: "wikcn-archive",
    }, "document", "archive"), new AbortController().signal)).rejects.toMatchObject({
      kind: "invalid_response", retriable: false,
    });

    protocol.reset();
    protocol.wikiMoveResponseParent = "wikcn-wrong-parent";
    await expect(executor().execute(claim({
      kind: "archive_wiki_node", archiveParentNodeToken: "wikcn-archive",
    }, "document", "archive"), new AbortController().signal)).rejects.toMatchObject({
      kind: "invalid_response", retriable: false,
    });

    protocol.reset();
    protocol.wikiMoveResponseNodeToken = "wikcn-other";
    await expect(executor().execute(claim({
      kind: "archive_wiki_node", archiveParentNodeToken: "wikcn-archive",
    }, "document", "archive"), new AbortController().signal)).rejects.toMatchObject({
      kind: "invalid_response", retriable: false,
    });

    protocol.reset();
    protocol.wikiMoveResponseSpaceId = "space-other";
    await expect(executor().execute(claim({
      kind: "archive_wiki_node", archiveParentNodeToken: "wikcn-archive",
    }, "document", "archive"), new AbortController().signal)).rejects.toMatchObject({
      kind: "invalid_response", retriable: false,
    });

    protocol.reset();
    protocol.wikiMovePersists = false;
    await expect(executor().execute(claim({
      kind: "archive_wiki_node", archiveParentNodeToken: "wikcn-archive",
    }, "document", "archive"), new AbortController().signal)).rejects.toMatchObject({ kind: "conflict" });
  });

  it("propagates caller AbortSignal through read-before-write", async () => {
    protocol.nextFailure = { kind: "delay", milliseconds: 150 };
    const controller = new AbortController();
    const pending = executor().execute(claim({
      kind: "document_text", documentBody: "new", expectedRevision: 7,
    }, "document"), controller.signal);
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: "aborted", retriable: false });
  });

  it("refreshes once after 401 and retries with the fresh token", async () => {
    protocol.refreshOnce = true;
    protocol.documentLines = ["same"];
    await expect(executor().execute(claim({
      kind: "document_text", documentBody: "same", expectedRevision: 7,
    }, "document"), new AbortController().signal)).resolves.toMatchObject({ receipt: { revision: 7 } });
    expect(protocol.tokenCount).toBe(2);
    expect(protocol.requests.some((request) => request.authorization === "Bearer tenant-2")).toBe(true);
  });

  it("preserves typed 403, 404, 409, 429, and 5xx provider classifications", async () => {
    const cases = [[403, "forbidden", false], [404, "not_found", false], [409, "conflict", false],
      [429, "rate_limited", true], [503, "server_error", true]] as const;
    for (const [status, kind, retriable] of cases) {
      protocol.nextFailure = { kind: "status", status };
      await expect(executor().execute(claim({
        kind: "document_text", documentBody: "new", expectedRevision: 7,
      }, "document"), new AbortController().signal)).rejects.toMatchObject({ kind, retriable, status });
    }
  });

  it("classifies a real socket timeout from the shared authenticated request", async () => {
    protocol.nextFailure = { kind: "delay", milliseconds: 120 };
    await expect(executor(BASE_IDENTITY, 30).execute(claim({
      kind: "document_text", documentBody: "new", expectedRevision: 7,
    }, "document"), new AbortController().signal)).rejects.toMatchObject({ kind: "timeout", retriable: true });
  });

  it("fails closed on a successful HTTP response containing invalid JSON", async () => {
    protocol.nextFailure = { kind: "invalid_json" };
    await expect(executor().execute(claim({
      kind: "document_text", documentBody: "new", expectedRevision: 7,
    }, "document"), new AbortController().signal)).rejects.toMatchObject({
      kind: "invalid_response", retriable: false,
    });
  });

  it("repairs every provider-effect crash window without a duplicate logical phase", async () => {
    // Create effect committed, then the socket disconnects before local settlement.
    protocol.disconnectAfterDocumentCreate = true;
    const task = claim({ kind: "document_text", documentBody: "new", expectedRevision: 7 }, "document");
    await expect(executor().execute(task, new AbortController().signal)).rejects.toMatchObject({
      kind: "network_error", retriable: true,
    });
    expect(protocol.effectCount).toBe(2);
    await expect(executor().execute(task, new AbortController().signal)).resolves.toEqual({
      receipt: { resourceId: "doccn-task", revision: 9 },
    });
    expect(protocol.effectCount).toBe(2);

    // Delete effect committed, then its response disconnects. Retry must replay
    // the exact delete token/request before continuing the create phase.
    protocol.reset();
    protocol.disconnectAfterDocumentDelete = true;
    await expect(executor().execute(task, new AbortController().signal)).rejects.toMatchObject({
      kind: "network_error", retriable: true,
    });
    expect(protocol.effectCount).toBe(1);
    await expect(executor().execute(task, new AbortController().signal)).resolves.toEqual({
      receipt: { resourceId: "doccn-task", revision: 9 },
    });
    expect(protocol.documentLines).toEqual(["new"]);
    expect(protocol.effectCount).toBe(2);

    // A process can exit after receiving the delete receipt but before calling
    // create. Produce that durable provider state with the real typed client.
    protocol.reset();
    const deleteToken = taskSyncProviderClientToken(task.outboxId, "document:delete");
    await wiredClients().docx.deleteChildren({
      documentId: "doccn-task",
      parentBlockId: "doccn-task",
      revisionId: 7,
      clientToken: deleteToken,
      startIndex: 0,
      endIndex: 1,
    });
    expect(protocol.effectCount).toBe(1);
    await expect(executor().execute(task, new AbortController().signal)).resolves.toEqual({
      receipt: { resourceId: "doccn-task", revision: 9 },
    });
    expect(protocol.documentLines).toEqual(["new"]);
    expect(protocol.effectCount).toBe(2);

    // Bitable PUT merges a patch. A committed PUT followed by disconnect must
    // compare only desired patch keys on replay and preserve untouched fields.
    protocol.reset();
    protocol.bitableFields = { Status: "old", Untouched: "keep" };
    protocol.disconnectAfterBitableUpdate = true;
    const bitableTask = claim({
      kind: "bitable_fields",
      fields: { Status: "new" },
      expectedFingerprint: taskSyncBitableFieldsFingerprint(protocol.bitableFields),
    }, "bitable");
    await expect(executor().execute(bitableTask, new AbortController().signal)).rejects.toMatchObject({
      kind: "network_error", retriable: true,
    });
    await expect(executor().execute(bitableTask, new AbortController().signal)).resolves.toEqual({
      receipt: { resourceId: "rec-task" },
    });
    expect(protocol.bitableFields).toEqual({ Status: "new", Untouched: "keep" });
    expect(protocol.effectCount).toBe(1);

    // Wiki move has no provider token, so read-before-write is the replay fence.
    protocol.reset();
    protocol.disconnectAfterWikiMove = true;
    const archiveTask = claim({
      kind: "archive_wiki_node", archiveParentNodeToken: "wikcn-archive",
    }, "document", "archive");
    await expect(executor().execute(archiveTask, new AbortController().signal)).rejects.toMatchObject({
      kind: "network_error", retriable: true,
    });
    await expect(executor().execute(archiveTask, new AbortController().signal)).resolves.toEqual({
      receipt: { resourceId: "wikcn-task" },
    });
    expect(protocol.wikiParent).toBe("wikcn-archive");
    expect(protocol.effectCount).toBe(1);
  });
});
