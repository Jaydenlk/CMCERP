import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { FeishuAuthClient } from "../src/modules/integrations/feishu/feishu-auth.client";
import {
  FeishuMessageClient,
  FeishuMessageError,
} from "../src/modules/integrations/feishu/feishu-message.client";
import {
  ResendHttpClient,
  ResendHttpError,
} from "../src/modules/notification/channels/email/resend-http.client";

const PROVIDER_KEY = "e_sKPQ_VCOJFILWzKMcckyAPQjXJH0f3jB7_nDe0fbg";

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: unknown;
}

type ResponseMode =
  | { readonly kind: "success" }
  | { readonly kind: "status"; readonly status: number }
  | { readonly kind: "invalid_json" }
  | { readonly kind: "missing_id" }
  | { readonly kind: "resend_conflict"; readonly name: string }
  | { readonly kind: "resend_conflict_bad_json" }
  | { readonly kind: "hold" };

async function readRequest(request: IncomingMessage): Promise<RecordedRequest> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return {
    method: request.method ?? "",
    url: request.url ?? "",
    headers: {
      authorization: request.headers.authorization,
      contentType: request.headers["content-type"],
      idempotencyKey: request.headers["idempotency-key"],
    },
    body: raw.length === 0 ? undefined : (JSON.parse(raw) as unknown),
  };
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json",
    connection: "close",
  });
  response.end(JSON.stringify(body));
}

class NotificationProtocolServer {
  readonly requests: RecordedRequest[] = [];
  feishuMode: ResponseMode = { kind: "success" };
  resendMode: ResponseMode = { kind: "success" };
  feishuEffects = 0;
  resendEffects = 0;
  private readonly feishuLedger = new Map<string, string>();
  private readonly resendLedger = new Map<string, string>();
  private firstError?: unknown;
  private readonly server = createServer(async (request, response) => {
    try {
      const recorded = await readRequest(request);
      this.requests.push(recorded);
      if (recorded.url === "/open-apis/auth/v3/tenant_access_token/internal") {
        sendJson(response, 200, {
          code: 0,
          msg: "success",
          tenant_access_token: "tenant-token",
          expire: 7200,
        });
        return;
      }
      if (recorded.url === "/open-apis/im/v1/messages?receive_id_type=open_id") {
        this.respondFeishu(recorded, response);
        return;
      }
      if (recorded.url === "/emails") {
        this.respondResend(recorded, response);
        return;
      }
      throw new Error(`Unexpected request ${recorded.method} ${recorded.url}`);
    } catch (error) {
      this.firstError ??= error;
      if (!response.headersSent) sendJson(response, 500, { error: "simulator_failure" });
      else response.destroy();
    }
  });

  async start(): Promise<{ readonly feishuBaseUrl: URL; readonly resendBaseUrl: URL }> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const { port } = this.server.address() as AddressInfo;
    return {
      feishuBaseUrl: new URL(`http://127.0.0.1:${port}/open-apis/`),
      resendBaseUrl: new URL(`http://127.0.0.1:${port}/`),
    };
  }

  reset(): void {
    this.requests.length = 0;
    this.feishuMode = { kind: "success" };
    this.resendMode = { kind: "success" };
    this.feishuEffects = 0;
    this.resendEffects = 0;
    this.feishuLedger.clear();
    this.resendLedger.clear();
    this.firstError = undefined;
  }

  assertHealthy(): void {
    const error = this.firstError;
    this.firstError = undefined;
    if (error) throw error;
  }

  async close(): Promise<void> {
    const closed = new Promise<void>((resolve, reject) => {
      this.server.close((error) => (error ? reject(error) : resolve()));
    });
    this.server.closeAllConnections();
    await closed;
  }

  private respondFeishu(request: RecordedRequest, response: ServerResponse): void {
    const mode = this.feishuMode;
    if (mode.kind === "hold") return;
    if (mode.kind === "invalid_json") {
      response.writeHead(200, { "content-type": "application/json", connection: "close" });
      response.end("not-json");
      return;
    }
    if (mode.kind === "missing_id") {
      sendJson(response, 200, { code: 0, msg: "success", data: {} });
      return;
    }
    if (mode.kind === "status") {
      sendJson(response, mode.status, { code: mode.status, msg: "sensitive upstream body" });
      return;
    }
    if (
      typeof request.body !== "object" ||
      request.body === null ||
      Array.isArray(request.body)
    ) {
      throw new Error("Feishu body is not an object");
    }
    const uuid = Reflect.get(request.body, "uuid");
    if (typeof uuid !== "string") throw new Error("Feishu uuid is missing");
    const existing = this.feishuLedger.get(uuid);
    const messageId = existing ?? `feishu-message-${this.feishuLedger.size + 1}`;
    if (!existing) {
      this.feishuLedger.set(uuid, messageId);
      this.feishuEffects += 1;
    }
    sendJson(response, 200, { code: 0, msg: "success", data: { message_id: messageId } });
  }

  private respondResend(request: RecordedRequest, response: ServerResponse): void {
    const mode = this.resendMode;
    if (mode.kind === "hold") return;
    if (mode.kind === "resend_conflict") {
      sendJson(response, 409, { name: mode.name, message: "sensitive upstream body" });
      return;
    }
    if (mode.kind === "resend_conflict_bad_json") {
      response.writeHead(409, { "content-type": "application/json", connection: "close" });
      response.end("not-json");
      return;
    }
    if (mode.kind === "invalid_json") {
      response.writeHead(200, { "content-type": "application/json", connection: "close" });
      response.end("not-json");
      return;
    }
    if (mode.kind === "missing_id") {
      sendJson(response, 200, {});
      return;
    }
    if (mode.kind === "status") {
      sendJson(response, mode.status, { message: "sensitive upstream body" });
      return;
    }
    const key = request.headers.idempotencyKey;
    if (!key) throw new Error("Resend idempotency key is missing");
    const existing = this.resendLedger.get(key);
    const messageId = existing ?? `resend-message-${this.resendLedger.size + 1}`;
    if (!existing) {
      this.resendLedger.set(key, messageId);
      this.resendEffects += 1;
    }
    sendJson(response, 200, { id: messageId });
  }
}

describe("notification delivery clients over real local HTTP sockets", () => {
  let simulator: NotificationProtocolServer;
  let feishuBaseUrl: URL;
  let resendBaseUrl: URL;

  beforeAll(async () => {
    simulator = new NotificationProtocolServer();
    ({ feishuBaseUrl, resendBaseUrl } = await simulator.start());
  });

  beforeEach(() => simulator.reset());
  afterEach(() => simulator.assertHealthy());
  afterAll(async () => simulator.close());

  function feishu(timeoutMs = 1_000): FeishuMessageClient {
    const auth = new FeishuAuthClient({
      baseUrl: feishuBaseUrl,
      appId: "cli_app",
      appSecret: "app-secret",
      timeoutMs,
    });
    return new FeishuMessageClient({ baseUrl: feishuBaseUrl, auth, timeoutMs });
  }

  function resend(timeoutMs = 1_000): ResendHttpClient {
    return new ResendHttpClient({
      baseUrl: resendBaseUrl,
      apiKey: "re_test_key",
      timeoutMs,
    });
  }

  it("sends the exact Feishu token and text-message contracts and reports accepted", async () => {
    await expect(feishu().sendText({
      openId: "ou_recipient",
      text: "incident summary",
      uuid: PROVIDER_KEY,
    })).resolves.toEqual({ status: "accepted", messageId: "feishu-message-1" });

    expect(simulator.requests).toEqual([
      {
        method: "POST",
        url: "/open-apis/auth/v3/tenant_access_token/internal",
        headers: {
          authorization: undefined,
          contentType: "application/json",
          idempotencyKey: undefined,
        },
        body: { app_id: "cli_app", app_secret: "app-secret" },
      },
      {
        method: "POST",
        url: "/open-apis/im/v1/messages?receive_id_type=open_id",
        headers: {
          authorization: "Bearer tenant-token",
          contentType: "application/json",
          idempotencyKey: undefined,
        },
        body: {
          receive_id: "ou_recipient",
          msg_type: "text",
          content: JSON.stringify({ text: "incident summary" }),
          uuid: PROVIDER_KEY,
        },
      },
    ]);
    expect(PROVIDER_KEY).toHaveLength(43);
  });

  it("sends the exact Resend REST contract", async () => {
    await expect(resend().send({
      from: "CMC ERP <notify@example.com>",
      to: "recipient@example.com",
      subject: "TaskSync incident",
      html: "<p>safe summary</p>",
      idempotencyKey: PROVIDER_KEY,
    })).resolves.toEqual({ id: "resend-message-1" });

    expect(simulator.requests).toEqual([{
      method: "POST",
      url: "/emails",
      headers: {
        authorization: "Bearer re_test_key",
        contentType: "application/json",
        idempotencyKey: PROVIDER_KEY,
      },
      body: {
        from: "CMC ERP <notify@example.com>",
        to: "recipient@example.com",
        subject: "TaskSync incident",
        html: "<p>safe summary</p>",
      },
    }]);
  });

  it("reuses one Feishu effect and response for the same uuid", async () => {
    const client = feishu();
    const input = { openId: "ou_recipient", text: "same", uuid: PROVIDER_KEY };
    const first = await client.sendText(input);
    const second = await client.sendText(input);

    expect(second).toEqual(first);
    expect(simulator.feishuEffects).toBe(1);
  });

  it("reuses one Resend effect and response for the same Idempotency-Key", async () => {
    const client = resend();
    const input = {
      from: "notify@example.com",
      to: "recipient@example.com",
      subject: "same",
      html: "same",
      idempotencyKey: PROVIDER_KEY,
    };
    const first = await client.send(input);
    const second = await client.send(input);

    expect(second).toEqual(first);
    expect(simulator.resendEffects).toBe(1);
  });

  it.each([
    [400, "invalid_response"],
    [401, "auth_error"],
    [403, "forbidden"],
    [409, "idempotency_conflict"],
    [429, "rate_limited"],
    [500, "server_error"],
    [503, "server_error"],
  ] as const)("classifies Feishu HTTP %s without exposing its body", async (status, kind) => {
    simulator.feishuMode = { kind: "status", status };
    await expect(feishu().sendText({
      openId: "ou_recipient",
      text: "safe",
      uuid: PROVIDER_KEY,
    })).rejects.toMatchObject<Partial<FeishuMessageError>>({ kind });
  });

  it.each([
    [400, "invalid_response"],
    [401, "auth_error"],
    [403, "forbidden"],
    [429, "rate_limited"],
    [500, "server_error"],
    [503, "server_error"],
  ] as const)("classifies Resend HTTP %s without exposing its body", async (status, kind) => {
    simulator.resendMode = { kind: "status", status };
    await expect(resend().send({
      from: "notify@example.com",
      to: "recipient@example.com",
      subject: "safe",
      html: "safe",
      idempotencyKey: PROVIDER_KEY,
    })).rejects.toMatchObject<Partial<ResendHttpError>>({ kind });
  });

  it.each([
    ["invalid_idempotent_request", false],
    ["concurrent_idempotent_requests", true],
  ] as const)(
    "classifies Resend 409 %s as an idempotency conflict with retriable=%s",
    async (name, retriable) => {
      simulator.resendMode = { kind: "resend_conflict", name };
      await expect(resend().send({
        from: "notify@example.com",
        to: "recipient@example.com",
        subject: "safe",
        html: "safe",
        idempotencyKey: PROVIDER_KEY,
      })).rejects.toMatchObject({
        kind: "idempotency_conflict",
        retriable,
        status: 409,
      });
    },
  );

  it("rejects an unknown Resend 409 name as an invalid response", async () => {
    simulator.resendMode = { kind: "resend_conflict", name: "unknown_conflict" };
    await expect(resend().send({
      from: "notify@example.com",
      to: "recipient@example.com",
      subject: "safe",
      html: "safe",
      idempotencyKey: PROVIDER_KEY,
    })).rejects.toMatchObject({ kind: "invalid_response", retriable: false });
  });

  it("rejects malformed Resend 409 JSON as an invalid response", async () => {
    simulator.resendMode = { kind: "resend_conflict_bad_json" };
    await expect(resend().send({
      from: "notify@example.com",
      to: "recipient@example.com",
      subject: "safe",
      html: "safe",
      idempotencyKey: PROVIDER_KEY,
    })).rejects.toMatchObject({ kind: "invalid_response", retriable: false });
  });

  it("rejects invalid Feishu success JSON", async () => {
    simulator.feishuMode = { kind: "invalid_json" };
    await expect(feishu().sendText({
      openId: "ou_recipient",
      text: "safe",
      uuid: PROVIDER_KEY,
    })).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("rejects invalid Resend success JSON", async () => {
    simulator.resendMode = { kind: "invalid_json" };
    await expect(resend().send({
      from: "notify@example.com",
      to: "recipient@example.com",
      subject: "safe",
      html: "safe",
      idempotencyKey: PROVIDER_KEY,
    })).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("rejects a Feishu success envelope without message_id", async () => {
    simulator.feishuMode = { kind: "missing_id" };
    await expect(feishu().sendText({
      openId: "ou_recipient",
      text: "safe",
      uuid: PROVIDER_KEY,
    })).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("rejects a Resend success envelope without id", async () => {
    simulator.resendMode = { kind: "missing_id" };
    await expect(resend().send({
      from: "notify@example.com",
      to: "recipient@example.com",
      subject: "safe",
      html: "safe",
      idempotencyKey: PROVIDER_KEY,
    })).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("times out Feishu without returning provider data", async () => {
    simulator.feishuMode = { kind: "hold" };
    await expect(feishu(25).sendText({
      openId: "ou_recipient",
      text: "safe",
      uuid: PROVIDER_KEY,
    })).rejects.toMatchObject({ kind: "timeout" });
  });

  it("times out Resend without returning provider data", async () => {
    simulator.resendMode = { kind: "hold" };
    await expect(resend(25).send({
      from: "notify@example.com",
      to: "recipient@example.com",
      subject: "safe",
      html: "safe",
      idempotencyKey: PROVIDER_KEY,
    })).rejects.toMatchObject({ kind: "timeout" });
  });

  it("honors a caller-aborted Feishu request", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(feishu().sendText({
      openId: "ou_recipient",
      text: "safe",
      uuid: PROVIDER_KEY,
      signal: controller.signal,
    })).rejects.toMatchObject({ kind: "network_error", retriable: false });
  });

  it("honors a caller-aborted Resend request", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(resend().send({
      from: "notify@example.com",
      to: "recipient@example.com",
      subject: "safe",
      html: "safe",
      idempotencyKey: PROVIDER_KEY,
      signal: controller.signal,
    })).rejects.toMatchObject({ kind: "network_error", retriable: false });
  });

  it("never logs request headers, bodies, tokens or secrets", async () => {
    const spies = ["debug", "info", "log", "warn", "error"].map((name) =>
      jest.spyOn(console, name as "debug").mockImplementation(() => undefined),
    );
    try {
      await feishu().sendText({
        openId: "ou_sensitive",
        text: "sensitive-message-body",
        uuid: PROVIDER_KEY,
      });
      await resend().send({
        from: "notify@example.com",
        to: "sensitive@example.com",
        subject: "sensitive-subject",
        html: "sensitive-email-body",
        idempotencyKey: PROVIDER_KEY,
      });
      expect(spies.every((spy) => spy.mock.calls.length === 0)).toBe(true);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
