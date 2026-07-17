// `WechatApiClient` 协议层单测 — 用本地 loopback HTTP 服务器模拟微信 ClawBot
// 端点（不真调 `ilinkai.weixin.qq.com`，质量红线"不真调微信 API 跑测试"）。
// 直接对真实类发真实 HTTP 请求（而非 mock `fetch`），验证的是"header/URL/body
// 组装是否真的按协议要求走"，同 `resend-http.client.ts` 系列真实 HTTP 客户端
// 的既有测试哲学（用真实 wire 往返代替对内部实现细节的白盒断言）。
import "reflect-metadata";
import { createServer, IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WechatApiClient } from "./wechat-api.client";

interface CapturedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  bodyJson: unknown;
}

type Handler = (req: CapturedRequest, res: ServerResponse) => void;

async function startServer(handler: Handler): Promise<{ server: Server; baseUrl: URL; captured: CapturedRequest[] }> {
  const captured: CapturedRequest[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let bodyJson: unknown;
      try {
        bodyJson = raw ? JSON.parse(raw) : undefined;
      } catch {
        bodyJson = undefined;
      }
      const captured_req: CapturedRequest = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        bodyJson,
      };
      captured.push(captured_req);
      handler(captured_req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return { server, baseUrl: new URL(`http://127.0.0.1:${address.port}/`), captured };
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(text);
}

describe("WechatApiClient（协议层，loopback 服务器，不真调微信 API）", () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      await closeServer(server);
      server = undefined;
    }
  });

  describe("getBotQrcode", () => {
    it("[正常] POST 到 ilink/bot/get_bot_qrcode，header 含 AuthorizationType/iLink-App-Id/iLink-App-ClientVersion/X-WECHAT-UIN，无 Authorization（尚无 token）", async () => {
      const started = await startServer((req, res) => {
        sendJson(res, 200, { qrcode: "qr-123", qrcode_img_content: "https://example.test/qr.png" });
      });
      server = started.server;
      const client = new WechatApiClient();

      const result = await client.getBotQrcode({ baseUrl: started.baseUrl });

      expect(result).toEqual({ qrcode: "qr-123", qrcodeImgContent: "https://example.test/qr.png" });
      expect(started.captured).toHaveLength(1);
      const req = started.captured[0];
      expect(req.method).toBe("POST");
      expect(req.url).toContain("ilink/bot/get_bot_qrcode");
      expect(req.url).toContain("bot_type=3");
      expect(req.headers.authorizationtype).toBe("ilink_bot_token");
      expect(req.headers["ilink-app-id"]).toBe("bot");
      expect(req.headers["ilink-app-clientversion"]).toBeDefined();
      expect(req.headers["x-wechat-uin"]).toBeDefined();
      expect(req.headers.authorization).toBeUndefined();
      expect(req.bodyJson).toEqual({ local_token_list: [] });
    });

    it("[正常] 每次调用 X-WECHAT-UIN 都不同（官方 randomWechatUin() 每次重新生成，非稳定指纹）", async () => {
      const started = await startServer((req, res) => {
        sendJson(res, 200, { qrcode: "qr", qrcode_img_content: "url" });
      });
      server = started.server;
      const client = new WechatApiClient();

      await client.getBotQrcode({ baseUrl: started.baseUrl });
      await client.getBotQrcode({ baseUrl: started.baseUrl });

      const uinA = started.captured[0].headers["x-wechat-uin"];
      const uinB = started.captured[1].headers["x-wechat-uin"];
      expect(uinA).not.toBe(uinB);
    });

    it("[异常] 响应缺字段 → 抛错（不静默返回半截结果）", async () => {
      const started = await startServer((req, res) => sendJson(res, 200, {}));
      server = started.server;
      const client = new WechatApiClient();
      await expect(client.getBotQrcode({ baseUrl: started.baseUrl })).rejects.toThrow();
    });
  });

  describe("getQrcodeStatus", () => {
    it("[正常] GET 请求，只带 common headers（无 Authorization/X-WECHAT-UIN/Content-Type，官方非对称设计）", async () => {
      const started = await startServer((req, res) => {
        sendJson(res, 200, { status: "wait" });
      });
      server = started.server;
      const client = new WechatApiClient();

      const result = await client.getQrcodeStatus({ baseUrl: started.baseUrl, qrcode: "qr-abc", timeoutMs: 2000 });

      expect(result.status).toBe("wait");
      const req = started.captured[0];
      expect(req.method).toBe("GET");
      expect(req.url).toContain("qrcode=qr-abc");
      expect(req.headers.authorizationtype).toBeUndefined();
      expect(req.headers["x-wechat-uin"]).toBeUndefined();
      expect(req.headers.authorization).toBeUndefined();
      expect(req.headers["ilink-app-id"]).toBe("bot");
    });

    it("[正常] confirmed 状态透传 bot_token/ilink_user_id/baseurl/redirect_host", async () => {
      const started = await startServer((req, res) => {
        sendJson(res, 200, {
          status: "confirmed",
          bot_token: "secret-bot-token",
          ilink_bot_id: "bot-1",
          ilink_user_id: "o9cq_abc@im.wechat",
          baseurl: "https://idc2.example.test/",
          redirect_host: "idc2.example.test",
        });
      });
      server = started.server;
      const client = new WechatApiClient();

      const result = await client.getQrcodeStatus({ baseUrl: started.baseUrl, qrcode: "qr-xyz", timeoutMs: 2000 });

      expect(result).toEqual({
        status: "confirmed",
        botToken: "secret-bot-token",
        ilinkBotId: "bot-1",
        ilinkUserId: "o9cq_abc@im.wechat",
        baseUrl: "https://idc2.example.test/",
        redirectHost: "idc2.example.test",
      });
    });

    it("[正常] verifyCode 参数被附加到查询串", async () => {
      const started = await startServer((req, res) => sendJson(res, 200, { status: "wait" }));
      server = started.server;
      const client = new WechatApiClient();

      await client.getQrcodeStatus({ baseUrl: started.baseUrl, qrcode: "qr-1", verifyCode: "8842", timeoutMs: 2000 });

      expect(started.captured[0].url).toContain("verify_code=8842");
    });

    it("[边界] 客户端超时（长轮询）→ 视为 status='wait'，不是错误（服务端 hold 期间无新状态=正常控制流）", async () => {
      const started = await startServer(() => {
        // 故意不响应，模拟服务端长时间 hold。
      });
      server = started.server;
      const client = new WechatApiClient();

      const result = await client.getQrcodeStatus({ baseUrl: started.baseUrl, qrcode: "qr-timeout", timeoutMs: 150 });
      expect(result).toEqual({ status: "wait" });
    });
  });

  describe("getUpdates", () => {
    it("[正常] POST 带 Authorization: Bearer <token>，body 含 get_updates_buf/base_info，解析出 messages+nextCursor", async () => {
      const started = await startServer((req, res) => {
        sendJson(res, 200, {
          msgs: [
            {
              from_user_id: "userA@im.wechat",
              to_user_id: "bot-1",
              create_time_ms: 1_700_000_000_000,
              context_token: "ctx-token-1",
              item_list: [{ type: 1, msg_id: "m1", text_item: { text: "你好" } }],
            },
          ],
          get_updates_buf: "cursor-2",
        });
      });
      server = started.server;
      const client = new WechatApiClient();

      const result = await client.getUpdates({
        baseUrl: started.baseUrl,
        botToken: "bot-token-abc",
        cursor: "cursor-1",
        timeoutMs: 2000,
      });

      expect(result.ok).toBe(true);
      expect(result.nextCursor).toBe("cursor-2");
      expect(result.messages).toEqual([
        {
          fromUserId: "userA@im.wechat",
          toUserId: "bot-1",
          createTimeMs: 1_700_000_000_000,
          sessionId: undefined,
          groupId: undefined,
          contextToken: "ctx-token-1",
          text: "你好",
          messageId: "m1",
        },
      ]);

      const req = started.captured[0];
      expect(req.method).toBe("POST");
      expect(req.headers.authorization).toBe("Bearer bot-token-abc");
      expect(req.bodyJson).toMatchObject({ get_updates_buf: "cursor-1" });
    });

    it("[核心] errcode=-14 → ok:false, errcode:-14 透传（供 worker 冷却决策使用，不在协议层吞掉）", async () => {
      const started = await startServer((req, res) => {
        sendJson(res, 200, { errcode: -14, errmsg: "session timeout" });
      });
      server = started.server;
      const client = new WechatApiClient();

      const result = await client.getUpdates({
        baseUrl: started.baseUrl,
        botToken: "stale-token",
        cursor: "",
        timeoutMs: 2000,
      });

      expect(result.ok).toBe(false);
      expect(result.errcode).toBe(-14);
      expect(result.errmsg).toBe("session timeout");
    });

    it("[边界] 长轮询客户端超时 → ok:true, messages:[], nextCursor 保持不变（游标不推进，不是错误）", async () => {
      const started = await startServer(() => {
        // 不响应，模拟服务端 hold 无新消息。
      });
      server = started.server;
      const client = new WechatApiClient();

      const result = await client.getUpdates({
        baseUrl: started.baseUrl,
        botToken: "tok",
        cursor: "cursor-unchanged",
        timeoutMs: 150,
      });

      expect(result).toEqual({ ok: true, messages: [], nextCursor: "cursor-unchanged" });
    });

    it("[边界] 群聊消息（group_id 存在）字段原样透传，由 worker 层决定丢弃（协议层不做业务判断）", async () => {
      const started = await startServer((req, res) => {
        sendJson(res, 200, {
          msgs: [{ from_user_id: "u1", group_id: "g1", item_list: [{ type: 1, text_item: { text: "群消息" } }] }],
          get_updates_buf: "cursor-3",
        });
      });
      server = started.server;
      const client = new WechatApiClient();

      const result = await client.getUpdates({ baseUrl: started.baseUrl, botToken: "t", cursor: "", timeoutMs: 2000 });
      expect(result.messages[0].groupId).toBe("g1");
    });
  });

  describe("sendMessage — ⚠️ 结果分类必须原样保留'不代表送达'的不确定性", () => {
    it("[核心] HTTP 200 空 body（无 ret/errcode/errmsg）→ kind='accepted_no_error_signal'，绝不是 success 布尔真值同义词", async () => {
      const started = await startServer((req, res) => sendJson(res, 200, {}));
      server = started.server;
      const client = new WechatApiClient();

      const outcome = await client.sendMessage({
        baseUrl: started.baseUrl,
        botToken: "t",
        toUserId: "u1",
        contextToken: "ctx",
        text: "hi",
        timeoutMs: 2000,
      });

      expect(outcome).toEqual({ kind: "accepted_no_error_signal" });
    });

    it("[核心] errcode:-14 → kind='server_rejected'，携带 errcode/errmsg", async () => {
      const started = await startServer((req, res) => sendJson(res, 200, { errcode: -14, errmsg: "session timeout" }));
      server = started.server;
      const client = new WechatApiClient();

      const outcome = await client.sendMessage({
        baseUrl: started.baseUrl,
        botToken: "t",
        toUserId: "u1",
        contextToken: "ctx",
        text: "hi",
        timeoutMs: 2000,
      });

      expect(outcome).toEqual({ kind: "server_rejected", errcode: -14, errmsg: "session timeout" });
    });

    it("[边界] 客户端超时（非长轮询端点）→ kind='network_error_or_timeout'，绝不当成功", async () => {
      const started = await startServer(() => {
        // 不响应。
      });
      server = started.server;
      const client = new WechatApiClient();

      const outcome = await client.sendMessage({
        baseUrl: started.baseUrl,
        botToken: "t",
        toUserId: "u1",
        contextToken: "ctx",
        text: "hi",
        timeoutMs: 150,
      });

      expect(outcome).toEqual({ kind: "network_error_or_timeout" });
    });

    it("[正常] POST body 含 to_user_id/context_token/item_list 文本项", async () => {
      const started = await startServer((req, res) => sendJson(res, 200, {}));
      server = started.server;
      const client = new WechatApiClient();

      await client.sendMessage({
        baseUrl: started.baseUrl,
        botToken: "t",
        toUserId: "target-user",
        contextToken: "ctx-42",
        text: "hello wechat",
        timeoutMs: 2000,
      });

      expect(started.captured[0].bodyJson).toMatchObject({
        msg: {
          to_user_id: "target-user",
          context_token: "ctx-42",
          item_list: [{ type: 1, text_item: { text: "hello wechat" } }],
        },
      });
    });
  });
});
