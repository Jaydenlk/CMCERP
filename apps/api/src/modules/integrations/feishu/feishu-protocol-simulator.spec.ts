import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { AddressInfo, Socket } from "node:net";
import { FeishuAuthClient } from "./feishu-auth.client";
import { FeishuApiError } from "./feishu-api.types";
import { FeishuBitableClient } from "./feishu-bitable.client";
import {
  FEISHU_BITABLE_RECORD_CHANGED_EVENT_TYPE,
  parseFeishuBitableRecordChangedEvent,
} from "./feishu-bitable-record-changed.event";
import { FeishuDocxClient } from "./feishu-docx.client";
import {
  FEISHU_DRIVE_SUBSCRIBE_FILE_TYPES,
  FeishuDriveClient,
} from "./feishu-drive.client";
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

function bitableRecordChangedEnvelope(actionList: readonly unknown[]): Record<string, unknown> {
  return {
    schema: "2.0",
    header: {
      event_id: "evt-bitable-1",
      event_type: "drive.file.bitable_record_changed_v1",
      tenant_key: "tenant-a",
      ignored_header_key: "ignored",
    },
    event: {
      file_token: "bascn-a",
      file_type: "bitable",
      table_id: "tbl-a",
      operator_id: {
        open_id: "ou-editor",
        union_id: "on-editor",
        user_id: "user-editor",
      },
      action_list: actionList,
      revision: 42,
      ignored_event_key: "ignored",
    },
  };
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
    drive: FeishuDriveClient;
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
      drive: new FeishuDriveClient({ baseUrl, auth, timeoutMs: 5000 }),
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

  it("checks a single Drive permission with the official auth contract", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request).toEqual({
        method: "GET",
        url: "/open-apis/drive/v1/permissions/doccn-a/members/auth?type=docx&action=edit",
        authorization: "Bearer tenant-token",
        contentType: undefined,
        body: undefined,
      });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: { auth_result: true },
      });
    });
    const { drive } = clients();

    await expect(drive.hasPermission("doccn-a", "docx", "edit")).resolves.toBe(true);
  });

  it.each([undefined, "true"])(
    "rejects a non-boolean Drive auth_result value %p",
    async (authResult) => {
      enqueueToken();
      simulator.enqueue((_request, response) => {
        sendJson(response, 200, {
          code: 0,
          msg: "success",
          data: authResult === undefined ? {} : { auth_result: authResult },
        });
      });
      const { drive } = clients();

      await expect(drive.hasPermission("doccn-a", "docx", "view"))
        .rejects.toMatchObject({ kind: "invalid_response", retriable: false });
    },
  );

  it("updates one Drive permission member with exact enums and notification disabled", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request).toEqual({
        method: "PUT",
        url: "/open-apis/drive/v1/permissions/doccn-a/members/ou-member?type=docx&need_notification=false",
        authorization: "Bearer tenant-token",
        contentType: "application/json",
        body: {
          member_type: "openid",
          perm: "view",
          perm_type: "container",
          type: "user",
        },
      });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          member: {
            member_type: "openid",
            member_id: "ou-member",
            perm: "view",
            perm_type: "container",
            type: "user",
          },
        },
      });
    });
    const { drive } = clients();

    await expect(drive.updateMemberPermission({
      token: "doccn-a",
      fileType: "docx",
      memberId: "ou-member",
      memberType: "openid",
      permission: "view",
      permissionType: "container",
      memberKind: "user",
    })).resolves.toEqual({
      memberType: "openid",
      memberId: "ou-member",
      permission: "view",
      permissionType: "container",
      memberKind: "user",
    });
  });

  it("rejects an unknown permission enum in a Drive member response", async () => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          member: {
            member_type: "openid",
            member_id: "ou-member",
            perm: "owner",
          },
        },
      });
    });
    const { drive } = clients();

    await expect(drive.updateMemberPermission({
      token: "doccn-a",
      fileType: "docx",
      memberId: "ou-member",
      memberType: "openid",
      permission: "view",
      permissionType: "container",
      memberKind: "user",
    })).rejects.toMatchObject({ kind: "invalid_response", retriable: false });
  });

  it("subscribes Bitable file events without a non-folder event_type", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request).toEqual({
        method: "POST",
        url: "/open-apis/drive/v1/files/bascn-a/subscribe?file_type=bitable",
        authorization: "Bearer tenant-token",
        contentType: undefined,
        body: undefined,
      });
      sendJson(response, 200, { code: 0, msg: "success", data: {} });
    });
    const { drive } = clients();

    await expect(drive.subscribeFileEvents("bascn-a", "bitable")).resolves.toBeUndefined();
  });

  it("excludes folder from the Drive subscription contract", () => {
    expect(FEISHU_DRIVE_SUBSCRIBE_FILE_TYPES).toEqual([
      "doc",
      "docx",
      "sheet",
      "bitable",
      "file",
      "slides",
    ]);
  });

  it("rejects a Drive subscription success envelope without data", async () => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, { code: 0, msg: "success" });
    });
    const { drive } = clients();

    await expect(drive.subscribeFileEvents("bascn-a", "bitable"))
      .rejects.toMatchObject({ kind: "invalid_response", retriable: false });
  });

  it("parses all official Bitable record actions without inventing a revision", () => {
    const addedValue = "{\"type\":1,\"value\":[{\"text\":\"added\"}]}";
    const editedBefore = "{\"type\":1,\"value\":[{\"text\":\"before\"}]}";
    const editedAfter = "{\"type\":1,\"value\":[{\"text\":\"after\"}]}";
    const deletedValue = "{\"type\":1,\"value\":[{\"text\":\"deleted\"}]}";
    const parsed = parseFeishuBitableRecordChangedEvent(bitableRecordChangedEnvelope([
      {
        action: "record_added",
        record_id: "rec-added",
        after_value: [{
          field_id: "fld-name",
          field_value: addedValue,
          ignored_field_key: "ignored",
        }],
        ignored_action_key: "ignored",
      },
      {
        action: "record_edited",
        record_id: "rec-edited",
        before_value: [{ field_id: "fld-name", field_value: editedBefore }],
        after_value: [{ field_id: "fld-name", field_value: editedAfter }],
      },
      {
        action: "record_deleted",
        record_id: "rec-deleted",
        before_value: [{ field_id: "fld-name", field_value: deletedValue }],
      },
    ]));

    expect(parsed).toEqual({
      schema: "2.0",
      eventId: "evt-bitable-1",
      eventType: FEISHU_BITABLE_RECORD_CHANGED_EVENT_TYPE,
      fileToken: "bascn-a",
      fileType: "bitable",
      tableId: "tbl-a",
      operatorId: {
        openId: "ou-editor",
        unionId: "on-editor",
        userId: "user-editor",
      },
      actions: [{
        action: "record_added",
        recordId: "rec-added",
        afterValue: [{ fieldId: "fld-name", fieldValue: addedValue }],
      }, {
        action: "record_edited",
        recordId: "rec-edited",
        beforeValue: [{ fieldId: "fld-name", fieldValue: editedBefore }],
        afterValue: [{ fieldId: "fld-name", fieldValue: editedAfter }],
      }, {
        action: "record_deleted",
        recordId: "rec-deleted",
        beforeValue: [{ fieldId: "fld-name", fieldValue: deletedValue }],
      }],
    });
    expect(parsed).not.toHaveProperty("revision");
  });

  it.each([
    ["record_added without after_value", { action: "record_added", record_id: "rec-a" }],
    ["record_deleted without before_value", { action: "record_deleted", record_id: "rec-a" }],
    ["record_edited without before_value", {
      action: "record_edited",
      record_id: "rec-a",
      after_value: [],
    }],
    ["record_edited without after_value", {
      action: "record_edited",
      record_id: "rec-a",
      before_value: [],
    }],
  ] as const)("rejects %s", (_name, action) => {
    expect(() => parseFeishuBitableRecordChangedEvent(
      bitableRecordChangedEnvelope([action]),
    )).toThrow(FeishuApiError);
  });

  it.each([
    ["schema", {
      ...bitableRecordChangedEnvelope([]),
      schema: "1.0",
    }],
    ["event id", {
      ...bitableRecordChangedEnvelope([]),
      header: { event_type: "drive.file.bitable_record_changed_v1" },
    }],
    ["event type", {
      ...bitableRecordChangedEnvelope([]),
      header: { event_id: "evt-a", event_type: "drive.file.other_v1" },
    }],
    ["file type", {
      ...bitableRecordChangedEnvelope([]),
      event: {
        file_token: "doccn-a",
        file_type: "docx",
        table_id: "tbl-a",
        operator_id: { open_id: "ou-a" },
        action_list: [],
      },
    }],
    ["operator identity", {
      ...bitableRecordChangedEnvelope([]),
      event: {
        file_token: "bascn-a",
        file_type: "bitable",
        table_id: "tbl-a",
        operator_id: {},
        action_list: [],
      },
    }],
  ] as const)("rejects an invalid Bitable event %s", (_name, payload) => {
    expect(() => parseFeishuBitableRecordChangedEvent(payload)).toThrow(FeishuApiError);
  });

  it.each([
    ["unknown action", { action: "record_archived", record_id: "rec-a" }],
    ["missing record id", { action: "record_added", after_value: [] }],
    ["non-array field values", {
      action: "record_added",
      record_id: "rec-a",
      after_value: {},
    }],
    ["missing field id", {
      action: "record_added",
      record_id: "rec-a",
      after_value: [{ field_value: "{}" }],
    }],
    ["non-string field value", {
      action: "record_added",
      record_id: "rec-a",
      after_value: [{ field_id: "fld-a", field_value: {} }],
    }],
  ] as const)("rejects a Bitable action with %s", (_name, action) => {
    expect(() => parseFeishuBitableRecordChangedEvent(
      bitableRecordChangedEnvelope([action]),
    )).toThrow(FeishuApiError);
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

  it("lists every direct Wiki child even when a permission-filtered page is empty", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request).toMatchObject({
        method: "GET",
        url: "/open-apis/wiki/v2/spaces/space-a/nodes?parent_node_token=wikcn-parent",
      });
      sendJson(response, 200, {
        code: 0,
        data: { items: [], has_more: true, page_token: "page-2" },
      });
    });
    simulator.enqueue((request, response) => {
      expect(request.url).toBe(
        "/open-apis/wiki/v2/spaces/space-a/nodes?parent_node_token=wikcn-parent&page_token=page-2",
      );
      sendJson(response, 200, {
        code: 0,
        data: {
          items: [{
            node_token: "wikcn-child",
            obj_token: "doccn-child",
            obj_type: "docx",
            space_id: "space-a",
            parent_node_token: "wikcn-parent",
            node_type: "origin",
            title: "[ERP:task-a] Task A",
            has_child: false,
            url: "https://example.feishu.cn/wiki/wikcn-child",
          }],
          has_more: false,
        },
      });
    });
    const { wiki } = clients();

    await expect(wiki.listAllChildren({
      spaceId: "space-a",
      parentNodeToken: "wikcn-parent",
    })).resolves.toEqual([{
      nodeToken: "wikcn-child",
      objectToken: "doccn-child",
      objectType: "docx",
      spaceId: "space-a",
      parentNodeToken: "wikcn-parent",
      nodeType: "origin",
      title: "[ERP:task-a] Task A",
      hasChild: false,
      url: "https://example.feishu.cn/wiki/wikcn-child",
    }]);
  });

  it("rejects a repeated Wiki child page token without looping", async () => {
    enqueueToken();
    for (let page = 0; page < 2; page += 1) {
      simulator.enqueue((_request, response) => {
        sendJson(response, 200, {
          code: 0,
          data: { items: [], has_more: true, page_token: "repeat-page" },
        });
      });
    }
    const { wiki } = clients();

    await expect(wiki.listAllChildren({
      spaceId: "space-a",
      parentNodeToken: "wikcn-parent",
    })).rejects.toMatchObject({ kind: "invalid_response", retriable: false });
    expect(simulator.requests).toHaveLength(3);
  });

  it("moves a Wiki node with the exact official wire contract", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request).toMatchObject({
        method: "POST",
        url: "/open-apis/wiki/v2/spaces/space-a/nodes/wikcn-task/move",
        body: {
          target_parent_token: "wikcn-archive",
          target_space_id: "space-a",
        },
      });
      sendJson(response, 200, {
        code: 0,
        data: { node: {
          node_token: "wikcn-task",
          obj_token: "doccn-task",
          obj_type: "docx",
          space_id: "space-a",
          parent_node_token: "wikcn-archive",
          node_type: "origin",
          title: "Task A",
        } },
      });
    });
    const { wiki } = clients();

    await expect(wiki.moveNode({
      spaceId: "space-a",
      nodeToken: "wikcn-task",
      targetSpaceId: "space-a",
      targetParentNodeToken: "wikcn-archive",
    })).resolves.toMatchObject({
      nodeToken: "wikcn-task",
      parentNodeToken: "wikcn-archive",
      title: "Task A",
    });
  });

  it("creates and reads a revision-pinned canonical Docx body across pages", async () => {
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
      expect(request.method).toBe("GET");
      expect(request.url).toBe("/open-apis/docx/v1/documents/doccn-a");
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: { document: { document_id: "doccn-a", revision_id: 1, title: "Task A" } },
      });
    });
    simulator.enqueue((request, response) => {
      expect(request.url).toBe(
        "/open-apis/docx/v1/documents/doccn-a/blocks?document_revision_id=1",
      );
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          items: [{
            block_id: "doccn-a",
            block_type: 1,
            parent_id: "",
            children: ["blk-a", "blk-plain", "blk-opaque"],
            page: { elements: [], style: {} },
          }],
          has_more: true,
          page_token: "next-a",
        },
      });
    });
    simulator.enqueue((request, response) => {
      expect(request.url).toBe(
        "/open-apis/docx/v1/documents/doccn-a/blocks?document_revision_id=1&page_token=next-a",
      );
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          items: [{
            block_id: "blk-a",
            parent_id: "doccn-a",
            block_type: 2,
            text: {
              style: { align: 1 },
              elements: [
                { text_run: { content: "正文", text_element_style: { bold: true } } },
                { mention_user: { user_id: "ou-a", text_element_style: {} } },
                { equation: { content: "x^2", text_element_style: {} } },
              ],
            },
          }, {
            block_id: "blk-plain",
            parent_id: "doccn-a",
            block_type: 2,
            text: {
              style: { align: 1, folded: false },
              elements: [{
                text_run: {
                  content: "普通文本",
                  text_element_style: {
                    bold: false,
                    inline_code: false,
                    italic: false,
                    strikethrough: false,
                    underline: false,
                  },
                },
              }],
            },
          }, {
            block_id: "blk-opaque",
            parent_id: "doccn-a",
            block_type: 27,
            image: { token: "img-token", width: 640, height: 480 },
          }],
          has_more: false,
          block_id_to_image_urls: [{
            block_id: "blk-opaque",
            image_url: "https://example.feishu.cn/image/opaque",
          }],
        },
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
    await expect(docx.readDocumentBody("doccn-a")).resolves.toMatchObject({
      documentId: "doccn-a",
      revisionId: 1,
      title: "Task A",
      rootBlockId: "doccn-a",
      unsupportedBlockIds: ["blk-a", "blk-opaque"],
      blockIdToImageUrls: {
        "blk-opaque": "https://example.feishu.cn/image/opaque",
      },
      blocks: [{
        blockId: "doccn-a",
        blockType: 1,
        children: ["blk-a", "blk-plain", "blk-opaque"],
        contentKey: "page",
      }, {
        blockId: "blk-a",
        blockType: 2,
        parentId: "doccn-a",
        children: [],
        contentKey: "text",
      }, {
        blockId: "blk-plain",
        blockType: 2,
        parentId: "doccn-a",
        children: [],
        contentKey: "text",
        overwriteSupported: true,
      }, {
        blockId: "blk-opaque",
        blockType: 27,
        parentId: "doccn-a",
        children: [],
        contentKey: "image",
      }],
    });
  });

  it("rejects a repeated Docx block page token without looping", async () => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        data: { document: { document_id: "doccn-a", revision_id: 3, title: "A" } },
      });
    });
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

    await expect(docx.readDocumentBody("doccn-a")).rejects.toMatchObject({
      kind: "invalid_response",
      retriable: false,
    });
    expect(simulator.requests).toHaveLength(4);
  });

  it.each([
    ["duplicate block ids", [
      { block_id: "doccn-a", block_type: 1, children: ["blk-a"], page: { elements: [] } },
      { block_id: "blk-a", parent_id: "doccn-a", block_type: 2, text: { elements: [] } },
      { block_id: "blk-a", parent_id: "doccn-a", block_type: 2, text: { elements: [] } },
    ]],
    ["a missing child", [
      { block_id: "doccn-a", block_type: 1, children: ["missing"], page: { elements: [] } },
    ]],
    ["a parent-child cycle", [
      { block_id: "doccn-a", block_type: 1, children: ["blk-a"], page: { elements: [] } },
      { block_id: "blk-a", parent_id: "doccn-a", block_type: 2, children: ["blk-b"], text: { elements: [] } },
      { block_id: "blk-b", parent_id: "blk-a", block_type: 2, children: ["blk-a"], text: { elements: [] } },
    ]],
    ["an unreachable block", [
      { block_id: "doccn-a", block_type: 1, page: { elements: [] } },
      { block_id: "blk-orphan", parent_id: "ghost", block_type: 2, text: { elements: [] } },
    ]],
    ["more than one page root", [
      { block_id: "doccn-a", block_type: 1, page: { elements: [] } },
      { block_id: "page-b", block_type: 1, page: { elements: [] } },
    ]],
    ["no page root", [
      { block_id: "blk-a", block_type: 2, text: { elements: [] } },
    ]],
    ["a non-string child id", [
      { block_id: "doccn-a", block_type: 1, children: [42], page: { elements: [] } },
    ]],
    ["a block without content", [
      { block_id: "doccn-a", block_type: 1 },
    ]],
    ["a child whose parent disagrees", [
      { block_id: "doccn-a", block_type: 1, children: ["blk-a"], page: { elements: [] } },
      { block_id: "blk-a", parent_id: "somewhere-else", block_type: 2, text: { elements: [] } },
    ]],
  ] as const)("rejects a Docx body containing %s", async (_name, items) => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        data: { document: { document_id: "doccn-a", revision_id: 9, title: "A" } },
      });
    });
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, { code: 0, data: { items, has_more: false } });
    });
    const { docx } = clients();

    await expect(docx.readDocumentBody("doccn-a")).rejects.toMatchObject({
      kind: "invalid_response",
      retriable: false,
    });
  });

  it("preserves an unknown text element but marks its block unsupported for overwrite", async () => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        data: { document: { document_id: "doccn-a", revision_id: 4, title: "A" } },
      });
    });
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        data: {
          items: [{
            block_id: "doccn-a",
            block_type: 1,
            children: ["blk-unknown-element"],
            page: { elements: [] },
          }, {
            block_id: "blk-unknown-element",
            parent_id: "doccn-a",
            block_type: 2,
            text: { elements: [{ future_element: { vendor_payload: "preserve-me" } }] },
          }],
          has_more: false,
        },
      });
    });
    const { docx } = clients();

    const body = await docx.readDocumentBody("doccn-a");
    expect(body.unsupportedBlockIds).toEqual(["blk-unknown-element"]);
    expect(body.blocks[1].content).toEqual({
      elements: [{ future_element: { vendor_payload: "preserve-me" } }],
    });
  });

  it("deletes Docx children with the official endpoint and wire contract", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request.method).toBe("DELETE");
      const url = new URL(request.url, "http://simulator");
      expect(url.pathname).toBe(
        "/open-apis/docx/v1/documents/doccn-a/blocks/blk-parent/children/batch_delete",
      );
      expect(url.searchParams.get("document_revision_id")).toBe("7");
      expect(url.searchParams.get("client_token")).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(request.body).toEqual({ start_index: 0, end_index: 1 });
      sendJson(response, 200, { code: 0, msg: "success", data: { document_revision_id: 8 } });
    });
    const { docx } = clients();

    await expect(
      docx.deleteChildren({
        documentId: "doccn-a",
        parentBlockId: "blk-parent",
        revisionId: 7,
        clientToken: "7fec6f14-08a8-4fd3-bf6f-fb0b5d1fbdc9",
        startIndex: 0,
        endIndex: 1,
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
      docx.deleteChildren({
        documentId: "doccn-a",
        parentBlockId: "blk-parent",
        revisionId: 1,
        clientToken: "business-key-is-not-a-uuid",
        startIndex: 0,
        endIndex: 1,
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

  it.each([
    ["negative start", -1, 1],
    ["fractional start", 0.5, 1],
    ["fractional end", 0, 1.5],
    ["end not greater than start", 1, 1],
  ] as const)("rejects a Docx child deletion range with %s", async (_name, startIndex, endIndex) => {
    const { docx } = clients();

    await expect(docx.deleteChildren({
      documentId: "doccn-a",
      parentBlockId: "blk-parent",
      revisionId: 1,
      clientToken: "7fec6f14-08a8-4fd3-bf6f-fb0b5d1fbdc9",
      startIndex,
      endIndex,
    })).rejects.toThrow("deletion range");
    expect(simulator.requests).toHaveLength(0);
  });

  it("searches Bitable pages and creates/updates typed records", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request.method).toBe("POST");
      expect(request.url).toBe(
        "/open-apis/bitable/v1/apps/app-a/tables/tbl-a/records/search?user_id_type=open_id",
      );
      expect(request.body).toEqual({
        automatic_fields: true,
        field_names: ["ERP ID"],
      });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          items: [{
            record_id: "rec-a",
            created_by: { id: "ou-creator", name: "Creator" },
            created_time: 1710000000000,
            last_modified_by: { id: "ou-editor", name: "Editor" },
            last_modified_time: 1710000001000,
            shared_url: "https://example.feishu.cn/base/shared/rec-a",
            record_url: "https://example.feishu.cn/base/record/rec-a",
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
      expect(request.url).toBe(
        "/open-apis/bitable/v1/apps/app-a/tables/tbl-a/records/search?user_id_type=open_id&page_token=next-a",
      );
      expect(request.body).toEqual({
        automatic_fields: true,
        field_names: ["ERP ID"],
      });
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
      expect(url.searchParams.get("user_id_type")).toBe("open_id");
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
        "/open-apis/bitable/v1/apps/app-a/tables/tbl-a/records/rec-c?ignore_consistency_check=false&user_id_type=open_id",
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
    expect(searched[0]).toMatchObject({
      createdBy: { openId: "ou-creator", name: "Creator" },
      createdTime: 1710000000000,
      lastModifiedBy: { openId: "ou-editor", name: "Editor" },
      lastModifiedTime: 1710000001000,
      sharedUrl: "https://example.feishu.cn/base/shared/rec-a",
      recordUrl: "https://example.feishu.cn/base/record/rec-a",
    });
    expect(searched[0].fields.Assignee).toEqual([
      {
        openId: "ou-a",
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
          Assignee: [{ openId: "ou-c" }],
          Document: { text: "Task C", link: "https://example.test/task-c" },
        },
      }),
    ).resolves.toMatchObject({
      recordId: "rec-c",
      fields: {
        Assignee: [{ openId: "ou-c", name: "Carol", email: "carol@example.test" }],
        Document: { text: "Task C", link: "https://example.test/task-c" },
      },
    });
    await expect(
      bitable.updateRecord({
        appToken: "app-a",
        tableId: "tbl-a",
        recordId: "rec-c",
        fields: { Version: 2, Assignee: [{ openId: "ou-d" }] },
      }),
    ).resolves.toMatchObject({
      recordId: "rec-c",
      fields: { Assignee: [{ openId: "ou-d", name: "David" }] },
    });
  });

  it("normalizes an empty creator email from automatic Bitable fields to absence", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request.body).toEqual({ automatic_fields: true });
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          items: [{
            record_id: "rec-empty-email",
            created_by: { id: "ou-creator", name: "Creator", email: "" },
            fields: {},
          }],
          has_more: false,
        },
      });
    });
    const { bitable } = clients();

    await expect(bitable.searchAllRecords({ appToken: "app-a", tableId: "tbl-a" }))
      .resolves.toEqual([{
        recordId: "rec-empty-email",
        createdBy: { openId: "ou-creator", name: "Creator" },
        fields: {},
      }]);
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

  it("reads Bitable app revision metadata from the official endpoint", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request).toMatchObject({
        method: "GET",
        url: "/open-apis/bitable/v1/apps/app-a",
      });
      sendJson(response, 200, {
        code: 0,
        data: { app: {
          app_token: "app-a",
          name: "Task Index",
          revision: 41,
          is_advanced: true,
          time_zone: "Asia/Shanghai",
          formula_type: 1,
          advance_version: "v2",
        } },
      });
    });
    const { bitable } = clients();

    await expect(bitable.getAppMetadata("app-a")).resolves.toEqual({
      appToken: "app-a",
      name: "Task Index",
      revision: 41,
      isAdvanced: true,
      timeZone: "Asia/Shanghai",
      formulaType: 1,
      advancedVersion: "v2",
    });
  });

  it("lists Bitable fields across pages with canonical metadata", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request.url).toBe(
        "/open-apis/bitable/v1/apps/app-a/tables/tbl-a/fields",
      );
      sendJson(response, 200, {
        code: 0,
        data: {
          items: [{
            field_id: "fld-erp-id",
            field_name: "ERP ID",
            type: 1,
            ui_type: "Text",
            is_primary: true,
            is_hidden: false,
            description: "Immutable ERP identifier",
            property: {},
          }],
          has_more: true,
          page_token: "fields-2",
        },
      });
    });
    simulator.enqueue((request, response) => {
      expect(request.url).toBe(
        "/open-apis/bitable/v1/apps/app-a/tables/tbl-a/fields?page_token=fields-2",
      );
      sendJson(response, 200, {
        code: 0,
        data: {
          items: [{
            field_id: "fld-status",
            field_name: "Status",
            type: 3,
            ui_type: "SingleSelect",
            property: { options: [{ id: "opt-open", name: "Open", color: 0 }] },
          }],
          has_more: false,
        },
      });
    });
    const { bitable } = clients();

    await expect(bitable.listAllFields({ appToken: "app-a", tableId: "tbl-a" }))
      .resolves.toEqual([{
        fieldId: "fld-erp-id",
        fieldName: "ERP ID",
        type: 1,
        uiType: "Text",
        isPrimary: true,
        isHidden: false,
        description: "Immutable ERP identifier",
        property: {},
      }, {
        fieldId: "fld-status",
        fieldName: "Status",
        type: 3,
        uiType: "SingleSelect",
        property: { options: [{ id: "opt-open", name: "Open", color: 0 }] },
      }]);
  });

  it("normalizes a null property on a real Bitable Text field to absence", async () => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        data: {
          items: [{
            field_id: "fld-text",
            field_name: "文本",
            is_extend: false,
            is_primary: true,
            is_synced: false,
            property: null,
            type: 1,
            ui_type: "Text",
          }],
          has_more: false,
        },
      });
    });
    const { bitable } = clients();

    await expect(bitable.listAllFields({ appToken: "app-a", tableId: "tbl-a" }))
      .resolves.toEqual([{
        fieldId: "fld-text",
        fieldName: "文本",
        isPrimary: true,
        type: 1,
        uiType: "Text",
      }]);
  });

  it.each([
    ["page token", "repeat-page", "fld-a", "fld-b"],
    ["field id", "page-2", "fld-duplicate", "fld-duplicate"],
  ] as const)("rejects a repeated Bitable field %s", async (_name, token, firstId, secondId) => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        data: {
          items: [{ field_id: firstId, field_name: "First", type: 1 }],
          has_more: true,
          page_token: token,
        },
      });
    });
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        data: {
          items: [{ field_id: secondId, field_name: "Second", type: 1 }],
          has_more: _name === "page token",
          ...(_name === "page token" ? { page_token: token } : {}),
        },
      });
    });
    const { bitable } = clients();

    await expect(bitable.listAllFields({ appToken: "app-a", tableId: "tbl-a" }))
      .rejects.toMatchObject({ kind: "invalid_response", retriable: false });
  });

  it("creates a Bitable field with a stable UUIDv4 client token", async () => {
    enqueueToken();
    simulator.enqueue((request, response) => {
      expect(request).toMatchObject({
        method: "POST",
        url: "/open-apis/bitable/v1/apps/app-a/tables/tbl-a/fields?client_token=976e5558-e3b1-46df-86fa-40d320ca6f11",
        body: {
          field_name: "ERP ID",
          type: 1,
          ui_type: "Text",
          description: { text: "Immutable ERP identifier", disable_sync: true },
        },
      });
      sendJson(response, 200, {
        code: 0,
        data: { field: {
          field_id: "fld-erp-id",
          field_name: "ERP ID",
          type: 1,
          ui_type: "Text",
          description: "Immutable ERP identifier",
        } },
      });
    });
    const { bitable } = clients();

    await expect(bitable.createField({
      appToken: "app-a",
      tableId: "tbl-a",
      clientToken: "976e5558-e3b1-46df-86fa-40d320ca6f11",
      fieldName: "ERP ID",
      type: 1,
      uiType: "Text",
      description: { text: "Immutable ERP identifier", disableSync: true },
    })).resolves.toMatchObject({ fieldId: "fld-erp-id", fieldName: "ERP ID" });
  });

  it.each([
    ["missing app token", { name: "Index", revision: 1 }],
    ["missing name", { app_token: "app-a", revision: 1 }],
    ["non-numeric revision", { app_token: "app-a", name: "Index", revision: "1" }],
    ["unknown advanced version", {
      app_token: "app-a", name: "Index", revision: 1, advance_version: "v3",
    }],
  ] as const)("rejects Bitable app metadata with %s", async (_name, app) => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, { code: 0, data: { app } });
    });
    const { bitable } = clients();

    await expect(bitable.getAppMetadata("app-a")).rejects.toMatchObject({
      kind: "invalid_response",
      retriable: false,
    });
  });

  it("normalizes an empty parent token on a top-level Wiki node to absence", async () => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          node: {
            node_token: "wikcn-top-level",
            obj_token: "doccn-top-level",
            obj_type: "docx",
            space_id: "space-a",
            parent_node_token: "",
          },
        },
      });
    });
    const { wiki } = clients();

    await expect(wiki.getNode({ token: "wikcn-top-level" })).resolves.toEqual({
      nodeToken: "wikcn-top-level",
      objectToken: "doccn-top-level",
      objectType: "docx",
      spaceId: "space-a",
    });
  });

  it("normalizes an empty title on a real top-level Bitable Wiki node to absence", async () => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        msg: "success",
        data: {
          node: {
            node_token: "wikcn-bitable",
            obj_token: "bascn-bitable",
            obj_type: "bitable",
            space_id: "space-a",
            parent_node_token: "",
            node_type: "origin",
            has_child: false,
            title: "",
          },
        },
      });
    });
    const { wiki } = clients();

    await expect(wiki.getNode({ token: "wikcn-bitable" })).resolves.toEqual({
      nodeToken: "wikcn-bitable",
      objectToken: "bascn-bitable",
      objectType: "bitable",
      spaceId: "space-a",
      nodeType: "origin",
      hasChild: false,
    });
  });

  it.each([
    ["missing field id", { field_name: "Field", type: 1 }],
    ["missing field name", { field_id: "fld-a", type: 1 }],
    ["non-numeric field type", { field_id: "fld-a", field_name: "Field", type: "1" }],
    ["non-object field property", {
      field_id: "fld-a", field_name: "Field", type: 1, property: 1,
    }],
  ] as const)("rejects Bitable field metadata with %s", async (_name, field) => {
    enqueueToken();
    simulator.enqueue((_request, response) => {
      sendJson(response, 200, {
        code: 0,
        data: { items: [field], has_more: false },
      });
    });
    const { bitable } = clients();

    await expect(bitable.listAllFields({ appToken: "app-a", tableId: "tbl-a" }))
      .rejects.toMatchObject({ kind: "invalid_response", retriable: false });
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
    [400, 131005, "not_found", false],
    [400, 131006, "forbidden", false],
    [400, 131007, "server_error", false],
    [400, 1061003, "not_found", false],
    [400, 1061004, "forbidden", false],
    [400, 1061045, "rate_limited", true],
    [400, 1770003, "not_found", false],
    [403, 1770032, "forbidden", false],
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

  // G39：以下 3 个用例断言"客户端 `timeoutMs` 早于模拟器人为延迟的响应到
  // 达前中止请求"，命门是两个数字之间要留出真实的时间差，而不是具体绝对值。
  // 原先 `timeoutMs: 30` vs 延迟 `150ms`（5倍余量）在 CI/夜间并发多 worker
  // 抢占 CPU 时，Node 定时器调度抖动可能吃掉大半个余量，2026-07-15/16 夜
  // 门禁日志记录了该用例的抖动。这里把两侧数值同比例放大约 2 倍
  // （`timeoutMs: 60`/延迟 `300ms`，仍保持约 5 倍比例，只是绝对余量从 120ms
  // 提升到 240ms），不改变"先超时后到达"这一断言语义，只降低对调度抖动的
  // 敏感度；用例自身运行时长仍远小于本文件默认 5s 用例超时，故不需要另加
  // 每用例的 Jest timeout 参数。
  it("aborts a timed-out request and returns a safe retriable error", async () => {
    enqueueToken();
    simulator.enqueue(async (_request, response) => {
      await new Promise<void>((resolve) => setTimeout(resolve, 300));
      if (!response.destroyed) sendJson(response, 200, { code: 0, data: {} });
    });
    const auth = new FeishuAuthClient({
      baseUrl,
      appId: "cli_app",
      appSecret: "app-secret",
      now: () => 1_000_000,
      timeoutMs: 60,
    });
    const docx = new FeishuDocxClient({ baseUrl, auth, timeoutMs: 60 });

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
      await new Promise<void>((resolve) => setTimeout(resolve, 300));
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
    const docx = new FeishuDocxClient({ baseUrl, auth, timeoutMs: 60 });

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
      await new Promise<void>((resolve) => setTimeout(resolve, 300));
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
      timeoutMs: 60,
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
        // G47：Wiki create 端点没有服务端幂等键，也不携带任何 ERP 业务字段
        // 可回读——`title` 是唯一可由客户端写入、后续又能被 `listAllChildren`
        // 读回的字段，故把稳定业务键（`KnowledgeItem.id`）编码进标题，
        // 崩溃恢复时按业务键精确匹配，避免同名节点误绑定（见
        // `feishu-write.processor.ts` `encodeFeishuNodeTitle()`）。
        title: "Knowledge A #erp-kb-id:knowledge-a",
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
    // G47：两阶段提交——外呼前先落 `feishuNodeCreationStartedAt` 标记（第一次
    // save），外呼成功后落 `feishuDocId`（第二次 save）。两次 save 都发生在
    // 同一个 item 引用上，故 `saved` 数组两个元素在 `execute()` 返回时都已是
    // 最终 `feishuDocId="doc-created"` 状态。
    expect(saved).toHaveLength(2);
    expect(saved[0].feishuNodeCreationStartedAt).not.toBeNull();
    expect(saved[1].feishuDocId).toBe("doc-created");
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
