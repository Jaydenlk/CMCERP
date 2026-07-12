import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { AddressInfo, Socket } from "node:net";
import { FeishuAuthClient } from "./feishu-auth.client";
import { FeishuApiError } from "./feishu-api.types";
import { FeishuBitableClient } from "./feishu-bitable.client";
import { FeishuDocxClient } from "./feishu-docx.client";
import { FeishuWikiClient } from "./feishu-wiki.client";
import { FeishuWriteProcessor } from "../../knowledge/queue/feishu-write.processor";
import { KnowledgeItem } from "../../knowledge/entities/knowledge-item.entity";

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly authorization?: string;
  readonly contentType?: string;
  readonly body: unknown;
}

type Responder = (
  request: RecordedRequest,
  response: ServerResponse,
) => void | Promise<void>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readRequest(request: IncomingMessage): Promise<RecordedRequest> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  let body: unknown = undefined;
  if (raw) {
    body = JSON.parse(raw) as unknown;
  }
  return {
    method: request.method ?? "",
    url: request.url ?? "",
    authorization: request.headers.authorization,
    contentType: request.headers["content-type"],
    body,
  };
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): void {
  response.writeHead(status, {
    "content-type": "application/json",
    ...headers,
    connection: "close",
  });
  response.end(JSON.stringify(body));
}

class ProtocolSimulator {
  private readonly responders: Responder[] = [];
  readonly requests: RecordedRequest[] = [];
  private firstError?: unknown;
  private readonly requestsBySocket = new Map<Socket, number>();
  private readonly server = createServer(async (request, response) => {
    this.requestsBySocket.set(
      request.socket,
      (this.requestsBySocket.get(request.socket) ?? 0) + 1,
    );
    try {
      const recorded = await readRequest(request);
      this.requests.push(recorded);
      const responder = this.responders.shift();
      if (!responder) throw new Error(`Unexpected protocol request: ${recorded.method} ${recorded.url}`);
      await responder(recorded, response);
    } catch (error) {
      this.firstError ??= error;
      if (!response.headersSent) {
        sendJson(response, 500, { code: 99999, msg: "protocol simulator assertion failed" });
      } else {
        response.destroy();
      }
    }
  });

  constructor() {
    this.server.maxRequestsPerSocket = 1;
    this.server.keepAliveTimeout = 1;
  }

  get maximumRequestsPerSocket(): number {
    return Math.max(0, ...this.requestsBySocket.values());
  }

  enqueue(responder: Responder): void {
    this.responders.push(responder);
  }

  async start(): Promise<URL> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address() as AddressInfo;
    return new URL(`http://127.0.0.1:${address.port}/open-apis/`);
  }

  reset(): void {
    this.firstError = undefined;
    this.responders.length = 0;
    this.requests.length = 0;
    this.requestsBySocket.clear();
  }

  assertDrained(): void {
    const firstError = this.firstError;
    const remainingResponders = this.responders.length;
    this.firstError = undefined;
    this.responders.length = 0;
    if (firstError) throw firstError;
    if (remainingResponders > 0) {
      throw new Error(`Protocol simulator has ${remainingResponders} unconsumed responders`);
    }
  }

  async close(): Promise<void> {
    const closed = new Promise<void>((resolve, reject) =>
      this.server.close((error) => (error ? reject(error) : resolve())),
    );
    this.server.closeIdleConnections();
    await closed;
  }
}

describe("Feishu protocol clients over a real local HTTP socket", () => {
  let simulator: ProtocolSimulator;
  let baseUrl: URL;

  beforeAll(async () => {
    simulator = new ProtocolSimulator();
    baseUrl = await simulator.start();
  });

  beforeEach(() => {
    simulator.reset();
  });

  afterEach(() => {
    simulator.assertDrained();
  });

  afterAll(async () => {
    await simulator.close();
  });

  function enqueueToken(token = "tenant-token", expire = 7200): void {
    simulator.enqueue((request, response) => {
      expect(request).toEqual({
        method: "POST",
        url: "/open-apis/auth/v3/tenant_access_token/internal",
        authorization: undefined,
        contentType: "application/json",
        body: { app_id: "cli_app", app_secret: "app-secret" },
      });
      sendJson(response, 200, { code: 0, msg: "success", tenant_access_token: token, expire });
    });
  }

  function clients(now: () => number = () => 1_000_000): {
    auth: FeishuAuthClient;
    wiki: FeishuWikiClient;
    docx: FeishuDocxClient;
    bitable: FeishuBitableClient;
  } {
    const auth = new FeishuAuthClient({
      baseUrl,
      appId: "cli_app",
      appSecret: "app-secret",
      now,
      timeoutMs: 5000,
    });
    return {
      auth,
      wiki: new FeishuWikiClient({ baseUrl, auth, timeoutMs: 5000 }),
      docx: new FeishuDocxClient({ baseUrl, auth, timeoutMs: 5000 }),
      bitable: new FeishuBitableClient({ baseUrl, auth, timeoutMs: 5000 }),
    };
  }

  it("caches the tenant token, refreshes near expiry, and merges concurrent refresh", async () => {
    let now = 1_000_000;
    enqueueToken("token-1", 120);
    const { auth } = clients(() => now);

    const first = await Promise.all([auth.getTenantAccessToken(), auth.getTenantAccessToken()]);
    expect(first).toEqual(["token-1", "token-1"]);
    expect(simulator.requests).toHaveLength(1);

    expect(await auth.getTenantAccessToken()).toBe("token-1");
    now += 61_000;
    enqueueToken("token-2", 7200);
    expect(await auth.getTenantAccessToken()).toBe("token-2");
  });

  it("refreshes once after 401 and then performs the wiki lookup", async () => {
    enqueueToken("stale-token");
    simulator.enqueue((request, response) => {
      expect(request.method).toBe("GET");
      expect(request.url).toBe("/open-apis/wiki/v2/spaces/get_node?token=node-a&obj_type=docx");
      expect(request.authorization).toBe("Bearer stale-token");
      sendJson(response, 401, { code: 99991663, msg: "token invalid" });
    });
    enqueueToken("fresh-token");
    simulator.enqueue((request, response) => {
      expect(request.authorization).toBe("Bearer fresh-token");
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          node: {
            node_token: "wikcn-node",
            obj_token: "doccn-a",
            obj_type: "docx",
            space_id: "space-a",
            parent_node_token: "wikcn-parent",
          },
        },
      });
    });
    const { wiki } = clients();

    await expect(wiki.getNode({ token: "node-a", objectType: "docx" })).resolves.toEqual({
      nodeToken: "wikcn-node",
      objectToken: "doccn-a",
      objectType: "docx",
      spaceId: "space-a",
      parentNodeToken: "wikcn-parent",
    });
  });

  it.each([
    [99991400, "rate_limited", true],
    [1254290, "rate_limited", true],
    [1770021, "conflict", false],
  ] as const)(
    "does not refresh the token when a 401 carries exact business code %s",
    async (code, kind, retriable) => {
      enqueueToken("valid-token");
      simulator.enqueue((_request, response) => {
        sendJson(response, 401, { code, msg: "exact business error" });
      });
      const { wiki } = clients();

      await expect(
        wiki.getNode({ token: "node-a", objectType: "docx" }),
      ).rejects.toMatchObject({ kind, status: 401, code, retriable });
      expect(simulator.requests).toHaveLength(2);
      expect(
        simulator.requests.filter((request) =>
          request.url.includes("tenant_access_token/internal"),
        ),
      ).toHaveLength(1);
    },
  );

  it("stops after one 401 refresh and returns a typed auth error", async () => {
    enqueueToken("stale-token");
    simulator.enqueue((_request, response) => {
      sendJson(response, 401, { code: 99991663, msg: "token invalid" });
    });
    enqueueToken("fresh-token");
    simulator.enqueue((_request, response) => {
      sendJson(response, 401, { code: 99991663, msg: "still invalid" });
    });
    const { wiki } = clients();

    await expect(
      wiki.getNode({ token: "node-a", objectType: "docx" }),
    ).rejects.toMatchObject({ kind: "auth_error", status: 401, retriable: false });
    expect(simulator.requests).toHaveLength(4);
  });

  it("creates a wiki node with the verified body", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/open-apis/wiki/v2/spaces/space-a/nodes");
      expect(request.authorization).toBe("Bearer tenant-token");
      expect(request.body).toEqual({
        parent_node_token: "wikcn-parent",
        node_type: "origin",
        obj_type: "docx",
        title: "Task A",
      });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: { node: { node_token: "wikcn-new", obj_token: "doccn-a", obj_type: "docx" } },
      });
    });
    const { wiki } = clients();

    await expect(
      wiki.createNode({
        spaceId: "space-a",
        parentNodeToken: "wikcn-parent",
        nodeType: "origin",
        objectType: "docx",
        title: "Task A",
      }),
    ).resolves.toEqual({ nodeToken: "wikcn-new", objectToken: "doccn-a", objectType: "docx" });
  });

  it("creates and reads a docx document, including block pagination", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/open-apis/docx/v1/documents");
      expect(request.body).toEqual({ folder_token: "folder-a", title: "Task A" });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: { document: { document_id: "doccn-a", revision_id: 1, title: "Task A" } },
      });
    });
    simulator.enqueue((request, response) => {
      expect(request.method).toBe("GET");
      expect(request.url).toBe("/open-apis/docx/v1/documents/doccn-a");
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: { document: { document_id: "doccn-a", revision_id: 1, title: "Task A" } },
      });
    });
    simulator.enqueue((request, response) => {
      expect(request.url).toBe("/open-apis/docx/v1/documents/doccn-a/blocks");
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: { items: [{ block_id: "blk-a", block_type: 2 }], has_more: true, page_token: "next-a" },
      });
    });
    simulator.enqueue((request, response) => {
      expect(request.url).toBe("/open-apis/docx/v1/documents/doccn-a/blocks?page_token=next-a");
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: { items: [{ block_id: "blk-b", block_type: 2 }], has_more: false },
      });
    });
    const { docx } = clients();

    await expect(docx.createDocument({ folderToken: "folder-a", title: "Task A" })).resolves.toEqual({
      documentId: "doccn-a",
      revisionId: 1,
      title: "Task A",
    });
    await expect(docx.getDocument("doccn-a")).resolves.toEqual({
      documentId: "doccn-a",
      revisionId: 1,
      title: "Task A",
    });
    await expect(docx.listAllBlocks("doccn-a")).resolves.toEqual([
      { blockId: "blk-a", blockType: 2 },
      { blockId: "blk-b", blockType: 2 },
    ]);
  });

  it("rejects a repeated Docx block page token without looping", async () => {
    enqueueToken();
    for (let page = 0; page < 2; page += 1) {
      simulator.enqueue((_request, response) => {
        sendJson(response, 200, {
          code: 0,
          msg: "success",
          data: { items: [], has_more: true, page_token: "repeat-page" },
        });
      });
    }
    const { docx } = clients();

    await expect(docx.listAllBlocks("doccn-a")).rejects.toMatchObject({
      kind: "invalid_response",
      retriable: false,
    });
    expect(simulator.requests).toHaveLength(3);
  });

  it("sends revision and the caller-persisted UUIDv4 client token for batch update", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request.method).toBe("PATCH");
      const url = new URL(request.url, "http://simulator");
      expect(url.pathname).toBe("/open-apis/docx/v1/documents/doccn-a/blocks/batch_update");
      expect(url.searchParams.get("document_revision_id")).toBe("7");
      expect(url.searchParams.get("client_token")).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(request.body).toEqual({ requests: [{ delete_blocks: { start_index: 0, end_index: 1 } }] });
      sendJson(response, 200, { code: 0, msg: "success", data: { document_revision_id: 8 } });
    });
    const { docx } = clients();

    await expect(
      docx.batchUpdate({
        documentId: "doccn-a",
        revisionId: 7,
        clientToken: "7fec6f14-08a8-4fd3-bf6f-fb0b5d1fbdc9",
        requests: [{ deleteBlocks: { startIndex: 0, endIndex: 1 } }],
      }),
    ).resolves.toEqual({ revisionId: 8 });
  });

  it("creates initial Docx text children under the page block with a persisted UUIDv4 token", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request.method).toBe("POST");
      const url = new URL(request.url, "http://simulator");
      expect(url.pathname).toBe(
        "/open-apis/docx/v1/documents/doccn-a/blocks/doccn-a/children",
      );
      expect(url.searchParams.get("document_revision_id")).toBe("1");
      expect(url.searchParams.get("client_token")).toBe(
        "9f864a29-710c-4cad-b0ae-b92b94f5bdaf",
      );
      expect(request.body).toEqual({
        children: [
          {
            block_type: 2,
            text: {
              elements: [
                { text_run: { content: "正文第一段", text_element_style: {} } },
              ],
              style: {},
            },
          },
        ],
        index: 0,
      });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: { document_revision_id: 2, children: [] },
      });
    });
    const { docx } = clients();

    await expect(
      docx.createTextChildren({
        documentId: "doccn-a",
        revisionId: 1,
        clientToken: "9f864a29-710c-4cad-b0ae-b92b94f5bdaf",
        blocks: ["正文第一段"],
      }),
    ).resolves.toEqual({ revisionId: 2 });
  });

  it("rejects arbitrary client tokens before making a write request", async () => {
    const { docx, bitable } = clients();

    await expect(
      docx.batchUpdate({
        documentId: "doccn-a",
        revisionId: 1,
        clientToken: "business-key-is-not-a-uuid",
        requests: [],
      }),
    ).rejects.toThrow("UUIDv4");
    await expect(
      bitable.createRecord({
        appToken: "app-a",
        tableId: "tbl-a",
        clientToken: "also-not-a-uuid",
        fields: {},
      }),
    ).rejects.toThrow("UUIDv4");
    expect(simulator.requests).toHaveLength(0);
  });

  it("searches Bitable pages and creates/updates typed records", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/open-apis/bitable/v1/apps/app-a/tables/tbl-a/records/search");
      expect(request.body).toEqual({ field_names: ["ERP ID"] });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          items: [{
            record_id: "rec-a",
            fields: {
              "ERP ID": [{ text: "task-a", type: "text" }],
              Assignee: [{
                id: "ou-a",
                name: "Alice",
                en_name: "alice",
                email: "alice@example.test",
                avatar_url: "https://example.test/alice.png",
                ignored_vendor_key: "ignored",
              }],
              Notes: [{
                text: "@Alice please review",
                type: "mention",
                link: "https://example.test/mention",
                token: "ou-a",
                mentionType: "User",
                ignored_vendor_key: "ignored",
              }],
              Document: { text: "Task A", link: "https://example.test/task-a" },
            },
          }],
          has_more: true,
          page_token: "next-a",
        },
      });
    });
    simulator.enqueue((request, response) => {
      expect(request.url).toBe("/open-apis/bitable/v1/apps/app-a/tables/tbl-a/records/search?page_token=next-a");
      expect(request.body).toEqual({ field_names: ["ERP ID"] });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: { items: [{ record_id: "rec-b", fields: { "ERP ID": "task-b" } }], has_more: false },
      });
    });
    simulator.enqueue((request, response) => {
      const url = new URL(request.url, "http://simulator");
      expect(request.method).toBe("POST");
      expect(url.pathname).toBe("/open-apis/bitable/v1/apps/app-a/tables/tbl-a/records");
      expect(url.searchParams.get("client_token")).toMatch(/^[0-9a-f-]{36}$/);
      expect(request.body).toEqual({
        fields: {
          "ERP ID": "task-c",
          Version: 1,
          Assignee: [{ id: "ou-c" }],
          Document: { text: "Task C", link: "https://example.test/task-c" },
        },
      });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          record: {
            record_id: "rec-c",
            fields: {
              "ERP ID": "task-c",
              Version: 1,
              Assignee: [{ id: "ou-c", name: "Carol", email: "carol@example.test" }],
              Document: { text: "Task C", link: "https://example.test/task-c" },
            },
          },
        },
      });
    });
    simulator.enqueue((request, response) => {
      expect(request.method).toBe("PUT");
      expect(request.url).toBe(
        "/open-apis/bitable/v1/apps/app-a/tables/tbl-a/records/rec-c?ignore_consistency_check=false",
      );
      expect(request.body).toEqual({
        fields: { Version: 2, Assignee: [{ id: "ou-d" }] },
      });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          record: {
            record_id: "rec-c",
            fields: {
              "ERP ID": "task-c",
              Version: 2,
              Assignee: [{ id: "ou-d", name: "David" }],
            },
          },
        },
      });
    });
    const { bitable } = clients();

    const searched = await bitable.searchAllRecords({
      appToken: "app-a",
      tableId: "tbl-a",
      fieldNames: ["ERP ID"],
    });
    expect(searched).toHaveLength(2);
    expect(searched[0].fields.Assignee).toEqual([
      {
        id: "ou-a",
        name: "Alice",
        enName: "alice",
        email: "alice@example.test",
        avatarUrl: "https://example.test/alice.png",
      },
    ]);
    expect(searched[0].fields.Notes).toEqual([
      {
        text: "@Alice please review",
        type: "mention",
        link: "https://example.test/mention",
        token: "ou-a",
        mentionType: "User",
      },
    ]);
    await expect(
      bitable.createRecord({
        appToken: "app-a",
        tableId: "tbl-a",
        clientToken: "ec5313de-213b-4d69-bce5-50a51bb097f7",
        fields: {
          "ERP ID": "task-c",
          Version: 1,
          Assignee: [{ id: "ou-c" }],
          Document: { text: "Task C", link: "https://example.test/task-c" },
        },
      }),
    ).resolves.toMatchObject({
      recordId: "rec-c",
      fields: {
        Assignee: [{ id: "ou-c", name: "Carol", email: "carol@example.test" }],
        Document: { text: "Task C", link: "https://example.test/task-c" },
      },
    });
    await expect(
      bitable.updateRecord({
        appToken: "app-a",
        tableId: "tbl-a",
        recordId: "rec-c",
        fields: { Version: 2, Assignee: [{ id: "ou-d" }] },
      }),
    ).resolves.toMatchObject({
      recordId: "rec-c",
      fields: { Assignee: [{ id: "ou-d", name: "David" }] },
    });
  });

  it("rejects a repeated Bitable page token without looping", async () => {
    enqueueToken();
    for (let page = 0; page < 2; page += 1) {
      simulator.enqueue((_request, response) => {
        sendJson(response, 200, {
          code: 0,
          msg: "success",
          data: { items: [], has_more: true, page_token: "repeat-page" },
        });
      });
    }
    const { bitable } = clients();

    await expect(
      bitable.searchAllRecords({ appToken: "app-a", tableId: "tbl-a" }),
    ).rejects.toMatchObject({ kind: "invalid_response", retriable: false });
    expect(simulator.requests).toHaveLength(3);
  });

  it("rejects malformed nested Bitable field values", async () => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          items: [{ record_id: "rec-bad", fields: { Assignee: [{ id: 42 }] } }],
          has_more: false,
        },
      });
    });
    const { bitable } = clients();

    await expect(
      bitable.searchAllRecords({ appToken: "app-a", tableId: "tbl-a" }),
    ).rejects.toMatchObject({ kind: "invalid_response", retriable: false });
  });

  it.each([
    [403, "forbidden"],
    [404, "not_found"],
    [409, "conflict"],
    [500, "server_error"],
  ] as const)("returns a safe typed %s error", async (status, kind) => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(
        response,
        status,
        { code: 1250001, msg: "sensitive upstream body", data: { secret: "must-not-leak" } },
        { "x-tt-logid": "req-safe-1" },
      );
    });
    const { docx } = clients();

    const error = await docx.getDocument("doccn-a").catch((value: unknown) => value);
    expect(error).toBeInstanceOf(FeishuApiError);
    expect(error).toMatchObject({ status, kind, code: 1250001, requestId: "req-safe-1" });
    expect(String(error)).not.toContain("sensitive upstream body");
    expect(String(error)).not.toContain("must-not-leak");
  });

  it("returns a retriable 429 error with Retry-After without sleeping", async () => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 429, { code: 99991400, msg: "rate limited" }, { "retry-after": "7" });
    });
    const { docx } = clients();

    await expect(docx.getDocument("doccn-a")).rejects.toMatchObject({
      kind: "rate_limited",
      status: 429,
      retriable: true,
      retryAfterSeconds: 7,
    });
  });

  it("surfaces the original wire assertion instead of disguising it as a network error", async () => {
    enqueueToken("broken-token");
    simulator.enqueue((request) => {
      expect(request.url).toBe("wire assertion sentinel");
    });
    const auth = new FeishuAuthClient({
      baseUrl,
      appId: "cli_app",
      appSecret: "app-secret",
      timeoutMs: 5000,
    });
    const docx = new FeishuDocxClient({ baseUrl, auth, timeoutMs: 5000 });

    await expect(docx.getDocument("doccn-a")).rejects.toMatchObject({
      kind: "server_error",
    });
    expect(() => simulator.assertDrained()).toThrow("wire assertion sentinel");
  });

  it.each([
    [400, 99991400, "rate_limited", true],
    [400, 1254290, "rate_limited", true],
    [400, 1770021, "conflict", false],
    [200, 1254291, "conflict", true],
    [400, 1255001, "server_error", true],
    [400, 1255002, "server_error", true],
    [200, 1255003, "server_error", true],
    [200, 1255004, "server_error", true],
    [200, 1255005, "server_error", true],
    [200, 1254607, "server_error", true],
  ] as const)(
    "classifies HTTP %s with Feishu business code %s",
    async (status, code, kind, retriable) => {
      enqueueToken();
      simulator.enqueue((_request, response) => {
        sendJson(response, status, { code, msg: "safe classification probe" });
      });
      const { docx } = clients();

      await expect(docx.getDocument("doccn-a")).rejects.toMatchObject({
        status,
        code,
        kind,
        retriable,
      });
    },
  );

  it.each([
    [400, 99991400, "rate_limited", true],
    [400, 1254290, "rate_limited", true],
  ] as const)(
    "classifies auth-token HTTP %s with business code %s as %s",
    async (status, code, kind, retriable) => {
      simulator.enqueue((_request, response) => {
        sendJson(response, status, { code, msg: "safe auth classification probe" });
      });
      const auth = new FeishuAuthClient({
        baseUrl,
        appId: "cli_app",
        appSecret: "app-secret",
        timeoutMs: 5000,
      });

      await expect(auth.getTenantAccessToken()).rejects.toMatchObject({
        status,
        code,
        kind,
        retriable,
      });
    },
  );

  it.each([
    ["auth", 429, "rate_limited"],
    ["auth", 503, "server_error"],
    ["authenticated", 429, "rate_limited"],
    ["authenticated", 503, "server_error"],
  ] as const)(
    "classifies a plain-text %s HTTP %s response as %s without leaking its body",
    async (target, status, kind) => {
      if (target === "authenticated") enqueueToken();
      simulator.enqueue((_request, response) => {
        response.writeHead(status, {
          "content-type": "text/plain",
          connection: "close",
        });
        response.end("sensitive plain-text upstream body");
      });
      const wired = clients();
      const request = target === "auth"
        ? wired.auth.getTenantAccessToken()
        : wired.docx.getDocument("doccn-a");

      const error = await request.catch((value: unknown) => value);
      expect(error).toMatchObject({ status, kind, retriable: true });
      expect(String(error)).not.toContain("sensitive plain-text upstream body");
    },
  );

  it.each([
    [429, "rate_limited"],
    [503, "server_error"],
  ] as const)(
    "classifies authenticated HTTP %s JSON without a numeric business code as %s",
    async (status, kind) => {
      enqueueToken();
      simulator.enqueue((_request, response) => {
        sendJson(response, status, { msg: "safe status-only failure" });
      });
      const { docx } = clients();

      await expect(docx.getDocument("doccn-a")).rejects.toMatchObject({
        status,
        kind,
        retriable: true,
      });
      expect(simulator.requests).toHaveLength(2);
    },
  );

  it("reads the official gateway reset header and rejects unreasonable retry values", async () => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(
        response,
        400,
        { code: 99991400, msg: "rate limited" },
        { "x-ogw-ratelimit-reset": "9" },
      );
    });
    const { docx } = clients();
    await expect(docx.getDocument("doccn-a")).rejects.toMatchObject({
      kind: "rate_limited",
      retryAfterSeconds: 9,
    });

    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(
        response,
        429,
        { code: 99991400, msg: "rate limited" },
        { "retry-after": "999999999", "x-ogw-ratelimit-reset": "-1" },
      );
    });
    const next = clients();
    const error = await next.docx.getDocument("doccn-a").catch((value: unknown) => value);
    expect(error).toMatchObject({ kind: "rate_limited" });
    expect(error).toHaveProperty("retryAfterSeconds", undefined);
  });

  it.each([
    ["invalid JSON", "not-json"],
    ["missing fields", JSON.stringify({ code: 0, msg: "success", data: {} })],
  ])("rejects %s without echoing the response", async (_name, body) => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      response.writeHead(200, {
        "content-type": "application/json",
        connection: "close",
      });
      response.end(body);
    });
    const { docx } = clients();

    const error = await docx.getDocument("doccn-a").catch((value: unknown) => value);
    expect(error).toMatchObject({ kind: "invalid_response", retriable: false });
    expect(String(error)).not.toContain(body);
  });

  it("aborts a timed-out request and returns a safe retriable error", async () => {
    enqueueToken();
    simulator.enqueue(async (_request, response) => {
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
      if (!response.destroyed) sendJson(response, 200, { code: 0, data: {} });
    });
    const auth = new FeishuAuthClient({
      baseUrl,
      appId: "cli_app",
      appSecret: "app-secret",
      now: () => 1_000_000,
      timeoutMs: 30,
    });
    const docx = new FeishuDocxClient({ baseUrl, auth, timeoutMs: 30 });

    const error = await docx.getDocument("doccn-a").catch((value: unknown) => value);
    expect(error).toMatchObject({ kind: "timeout", retriable: true });
    expect(isRecord(error)).toBe(true);
  });

  it("times out while reading a stalled authenticated response body", async () => {
    enqueueToken();
    simulator.enqueue(async (_request, response) => {
      response.writeHead(200, {
        "content-type": "application/json",
        connection: "close",
      });
      response.flushHeaders();
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
      if (!response.destroyed) {
        response.end(JSON.stringify({
          code: 0,
          data: { document: { document_id: "doccn-a", revision_id: 1, title: "A" } },
        }));
      }
    });
    const auth = new FeishuAuthClient({
      baseUrl,
      appId: "cli_app",
      appSecret: "app-secret",
      timeoutMs: 5000,
    });
    const docx = new FeishuDocxClient({ baseUrl, auth, timeoutMs: 30 });

    await expect(docx.getDocument("doccn-a")).rejects.toMatchObject({
      kind: "timeout",
      retriable: true,
    });
  });

  it("times out while reading a stalled auth-token response body", async () => {
    simulator.enqueue(async (_request, response) => {
      response.writeHead(200, {
        "content-type": "application/json",
        connection: "close",
      });
      response.flushHeaders();
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
      if (!response.destroyed) {
        response.end(JSON.stringify({
          code: 0,
          tenant_access_token: "late-token",
          expire: 7200,
        }));
      }
    });
    const auth = new FeishuAuthClient({
      baseUrl,
      appId: "cli_app",
      appSecret: "app-secret",
      timeoutMs: 30,
    });

    await expect(auth.getTenantAccessToken()).rejects.toMatchObject({
      kind: "timeout",
      retriable: true,
    });
  });

  it("honors a caller abort without classifying it as a retriable timeout", async () => {
    enqueueToken();
    let markRequestReached: (() => void) | undefined;
    const requestReached = new Promise<void>((resolve) => {
      markRequestReached = resolve;
    });
    simulator.enqueue(async (_request, response) => {
      markRequestReached?.();
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
      if (!response.destroyed) sendJson(response, 200, { code: 0, data: {} });
    });
    const { docx } = clients();
    const controller = new AbortController();
    const pending = docx.getDocument("doccn-a", controller.signal);
    await requestReached;
    controller.abort();

    await expect(pending).rejects.toMatchObject({
      kind: "aborted",
      retriable: false,
    });
  });

  it("processor creates a Wiki-owned Docx, writes its body, and persists the binding", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request).toMatchObject({
        method: "GET",
        url: "/open-apis/wiki/v2/spaces/get_node?token=folder-node",
        authorization: "Bearer tenant-token",
      });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          node: {
            node_token: "folder-node",
            obj_token: "folder-node",
            obj_type: "wiki",
            space_id: "space-a",
            parent_node_token: "root-node",
          },
        },
      });
    });
    simulator.enqueue((request, response) => {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/open-apis/wiki/v2/spaces/space-a/nodes");
      expect(request.body).toEqual({
        parent_node_token: "folder-node",
        node_type: "origin",
        obj_type: "docx",
        title: "Knowledge A",
      });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          node: {
            node_token: "wiki-created",
            obj_token: "doc-created",
            obj_type: "docx",
          },
        },
      });
    });
    simulator.enqueue((request, response) => {
      expect(request.url).toBe("/open-apis/docx/v1/documents/doc-created");
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          document: {
            document_id: "doc-created",
            revision_id: 1,
            title: "Knowledge A",
          },
        },
      });
    });
    simulator.enqueue((request, response) => {
      expect(request.method).toBe("POST");
      expect(request.url).toContain(
        "/open-apis/docx/v1/documents/doc-created/blocks/doc-created/children?",
      );
      expect(request.body).toMatchObject({
        children: [{ text: { elements: [{ text_run: { content: "正文" } }] } }],
      });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: { document_revision_id: 2 },
      });
    });
    const wired = clients();
    const item = Object.assign(new KnowledgeItem(), {
      id: "knowledge-a",
      title: "Knowledge A",
      feishuDocId: null,
    });
    const saved: KnowledgeItem[] = [];
    const processor = new FeishuWriteProcessor(
      {
        findOneBy: async () => item,
        save: async (value) => {
          saved.push(value);
          return value;
        },
      },
      {
        getClients: () => ({
          config: {
            appId: "cli_app",
            appSecret: "app-secret",
            baseUrl,
            wikiSpaceId: "space-a",
            taskFolderNodeToken: "folder-node",
            bitableAppToken: "app-a",
            bitableTableId: "tbl-a",
          },
          wiki: wired.wiki,
          docx: wired.docx,
          bitable: wired.bitable,
        }),
      },
    );

    await expect(
      processor.execute({
        knowledgeItemId: "knowledge-a",
        title: "Knowledge A",
        blocks: ["正文"],
        clientToken: "1a64b697-93c8-485a-9138-cfdbb4a463be",
      }),
    ).resolves.toEqual({ feishuDocId: "doc-created" });
    expect(saved).toHaveLength(1);
    expect(saved[0].feishuDocId).toBe("doc-created");
    const paths = simulator.requests.map((request) => new URL(request.url, "http://simulator").pathname);
    expect(paths.filter((path) => path.includes("/wiki/v2/spaces/get_node"))).toHaveLength(1);
    expect(paths.filter((path) => path.endsWith("/wiki/v2/spaces/space-a/nodes"))).toHaveLength(1);
    expect(paths.filter((path) => path.endsWith("/docx/v1/documents/doc-created"))).toHaveLength(1);
    expect(paths.filter((path) => path.endsWith("/children"))).toHaveLength(1);
  });

  it("processor returns an existing binding without another external request", async () => {
    const item = Object.assign(new KnowledgeItem(), {
      id: "knowledge-bound",
      feishuDocId: "doc-existing",
    });
    const processor = new FeishuWriteProcessor(
      {
        findOneBy: async () => item,
        save: async () => {
          throw new Error("save must not run");
        },
      },
      {
        getClients: () => {
          throw new Error("external clients must not be resolved");
        },
      },
    );

    await expect(
      processor.execute({
        knowledgeItemId: "knowledge-bound",
        title: "Already bound",
        blocks: ["must not write"],
        clientToken: "ca10f03d-5cc0-468f-a19c-f81e338a5b97",
      }),
    ).resolves.toEqual({ feishuDocId: "doc-existing" });
    expect(simulator.requests).toHaveLength(0);
  });

  it("uses at most one request per simulator socket", async () => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          document: { document_id: "doc-socket", revision_id: 1, title: "Socket" },
        },
      });
    });
    const { docx } = clients();

    await docx.getDocument("doc-socket");
    expect(simulator.maximumRequestsPerSocket).toBe(1);
  });
});
