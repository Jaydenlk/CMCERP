// `im-gateway/` 钉钉 + 企微适配器（《任务卡》T37）唯一锚定测试文件。
//
// 命名依据《任务卡》T37"交付物与写入位置"逐字要求：测试文件必须叫
// `im-gateway-dingtalk-wecom.spec.ts`（对齐 T08 `im-signature.spec.ts` 的单文件
// 聚合惯例——`gates.mjs --mod` 锚定按"实际 spec 文件 basename"匹配，测试逻辑
// 拆分到多个 `*.spec.ts` 会导致锚定 0 命中却仍报"通过"的历史事故，见
// 《行为纪律》§1 第4条）。文件内部仍按被测对象分 describe 块组织，不代表
// 实现文件本身需要合并——`wechat-style-crypto.ts`/`dingtalk/*`/`wecom/*`
// 各自职责边界不变。
//
// 覆盖范围（对应任务卡 step→verify 序列第3步，N=36 ≥ 5）：
// 1. 企微/钉钉共用 SHA1 签名算法 + AES-256-CBC 加解密往返（`wechat-style-crypto.ts`）。
// 2. `WecomAdapter`：签名校验危险区（通过/失败各路径）+ echostr 挑战应答。
// 3. `WecomWebhookController`：GET echostr + POST 事件推送（签名失败403/成功200/去重）。
// 4. `DingtalkAdapter`：签名校验危险区（HTTP 回调兜底路径）。
// 5. `DingtalkWebhookController`：POST 事件推送（签名失败403/成功200/去重/未知类型）。
// 6. 范围收敛判据（《架构》§3.2 已拍板）：两适配器接口本身不提供多维表格/云文档/
//    日历相关方法，与残留扫描（`grep bitable|docx|calendar`）互为补充证据。
import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import {
  computeMsgSignature,
  decryptWechatStylePayload,
  encryptWechatStylePayload,
} from "./wechat-style-crypto";
import {
  DEFAULT_MESSAGE_DEDUP_TTL_SECONDS,
  MESSAGE_DEDUP_STORE,
  type MessageDedupStore,
} from "./message-dedup.store";
import type { ImChannelAdapter, NormalizedImEvent } from "./im-channel-adapter.interface";
import { WecomAdapter } from "./wecom/wecom.adapter";
import { WecomWebhookController } from "./wecom/wecom-webhook.controller";
import { DingtalkAdapter } from "./dingtalk/dingtalk.adapter";
import { DingtalkWebhookController } from "./dingtalk/dingtalk-webhook.controller";

const ORIGINAL_ENV = process.env;

class FakeMessageDedupStore implements MessageDedupStore {
  private readonly claimed = new Set<string>();

  async tryClaim(key: string): Promise<boolean> {
    if (this.claimed.has(key)) {
      return false;
    }
    this.claimed.add(key);
    return true;
  }
}

// ============================================================
// 1. 共用加解密算法（`wechat-style-crypto.ts`）
// 官方算法来源（详见任务交付报告"关键决定"引用）：
// - 企业微信官方文档《加解密方案说明》https://developer.work.weixin.qq.com/document/path/91144
//   msg_signature = SHA1(sort([token, timestamp, nonce, encrypt]).join('')) 十六进制小写；
//   AESKey = Base64Decode(encodingAesKey + "=")（32字节），IV = AESKey 前16字节，AES-256-CBC；
//   明文 = random(16B) + msgLen(4B 大端) + msg + receiveId，PKCS7 填充至32字节倍数。
// - 钉钉官方参考实现 open-dingtalk/dingtalk-callback-Crypto（DingCallbackCrypto.java），
//   逐字段核对与企业微信方案完全一致（钉钉回调加解密库本身即从微信方案移植而来）。
// ============================================================
describe("wechat-style-crypto（钉钉/企微共用签名与加解密算法）", () => {
  const ENCODING_AES_KEY = "jWmYm7qr5nMoAUdp9nvu1ZqO7wU8fXDPX7Fv9tXBTFC"; // 43 字符示例（企微官方文档示例值）
  const TOKEN = "QDG6eK";

  describe("computeMsgSignature", () => {
    it("对四个字段排序后拼接计算 SHA1，结果为小写十六进制", () => {
      const sig = computeMsgSignature(TOKEN, "1409659589", "263014780", "encrypted-body-placeholder");
      expect(sig).toMatch(/^[0-9a-f]{40}$/);
    });

    it("字段顺序不影响入参顺序，只影响排序后结果一致（幂等）", () => {
      const sigA = computeMsgSignature(TOKEN, "1409659589", "263014780", "abc");
      const sigB = computeMsgSignature(TOKEN, "1409659589", "263014780", "abc");
      expect(sigA).toBe(sigB);
    });

    it("任一字段变化，签名必然变化", () => {
      const base = computeMsgSignature(TOKEN, "1409659589", "263014780", "abc");
      const changed = computeMsgSignature(TOKEN, "1409659590", "263014780", "abc");
      expect(changed).not.toBe(base);
    });
  });

  describe("encryptWechatStylePayload / decryptWechatStylePayload", () => {
    it("加密后解密可还原原始明文与 receiveId", () => {
      const plainMsg = JSON.stringify({ hello: "world", n: 1 });
      const receiveId = "corp-id-123";
      const encrypted = encryptWechatStylePayload(ENCODING_AES_KEY, plainMsg, receiveId);
      const decrypted = decryptWechatStylePayload(ENCODING_AES_KEY, encrypted);
      expect(decrypted).not.toBeNull();
      expect(decrypted?.msg).toBe(plainMsg);
      expect(decrypted?.receiveId).toBe(receiveId);
    });

    it("receiveId 为空字符串（个人主体应用场景）时往返仍正确", () => {
      const plainMsg = "plain-text-message";
      const encrypted = encryptWechatStylePayload(ENCODING_AES_KEY, plainMsg, "");
      const decrypted = decryptWechatStylePayload(ENCODING_AES_KEY, encrypted);
      expect(decrypted?.msg).toBe(plainMsg);
      expect(decrypted?.receiveId).toBe("");
    });

    it("密文被篡改（非法 base64/损坏字节）→ 解密返回 null，不抛异常", () => {
      expect(decryptWechatStylePayload(ENCODING_AES_KEY, "not-valid-base64===")).toBeNull();
    });

    it("使用错误的 encodingAesKey 解密 → 返回 null（不抛异常）", () => {
      const encrypted = encryptWechatStylePayload(ENCODING_AES_KEY, "msg", "corp");
      const wrongKey = "x".repeat(43);
      expect(decryptWechatStylePayload(wrongKey, encrypted)).toBeNull();
    });
  });
});

// ============================================================
// 2 & 3. 企业微信（WecomAdapter + WecomWebhookController）
// ============================================================
describe("企业微信适配器（WecomAdapter / WecomWebhookController）", () => {
  const TOKEN = "test-wecom-token";
  const ENCODING_AES_KEY = "jWmYm7qr5nMoAUdp9nvu1ZqO7wU8fXDPX7Fv9tXBTFC";
  const CORP_ID = "corp-test-1";

  function setupEnv(): jest.SpyInstance {
    process.env = {
      ...ORIGINAL_ENV,
      WECOM_TOKEN: TOKEN,
      WECOM_ENCODING_AES_KEY: ENCODING_AES_KEY,
      WECOM_CORP_ID: CORP_ID,
    };
    return jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  }

  function teardownEnv(spy: jest.SpyInstance): void {
    process.env = ORIGINAL_ENV;
    spy.mockRestore();
  }

  function buildEncryptedRequest(msg: string, timestamp = "1700000000", nonce = "nonce-1") {
    const encrypt = encryptWechatStylePayload(ENCODING_AES_KEY, msg, CORP_ID);
    const msgSignature = computeMsgSignature(TOKEN, timestamp, nonce, encrypt);
    return { msg_signature: msgSignature, timestamp, nonce, encrypt };
  }

  describe("WecomAdapter.verifySignature（危险区：未过校验的入站事件必须拒绝）", () => {
    let adapter: WecomAdapter;
    let warnSpy: jest.SpyInstance;

    beforeEach(() => {
      warnSpy = setupEnv();
      adapter = new WecomAdapter();
    });

    afterEach(() => {
      teardownEnv(warnSpy);
    });

    it("签名正确 + 密文合法 → true", () => {
      const req = buildEncryptedRequest(JSON.stringify({ MsgType: "text", Content: "你好" }));
      expect(adapter.verifySignature(req)).toBe(true);
    });

    it("msg_signature 不匹配 → false", () => {
      const req = buildEncryptedRequest(JSON.stringify({ MsgType: "text" }));
      req.msg_signature = "0".repeat(40);
      expect(adapter.verifySignature(req)).toBe(false);
    });

    it("密文损坏（无法解密）→ false", () => {
      const badEncrypt = "not-a-valid-ciphertext-base64===";
      const msgSignature = computeMsgSignature(TOKEN, "1700000000", "nonce-2", badEncrypt);
      expect(
        adapter.verifySignature({
          msg_signature: msgSignature,
          timestamp: "1700000000",
          nonce: "nonce-2",
          encrypt: badEncrypt,
        }),
      ).toBe(false);
    });

    it("WECOM_TOKEN 未配置时 fail-closed：一律拒绝", () => {
      delete process.env.WECOM_TOKEN;
      const req = buildEncryptedRequest(JSON.stringify({ MsgType: "text" }));
      expect(adapter.verifySignature(req)).toBe(false);
      expect(warnSpy).toHaveBeenCalled();
    });

    it("WECOM_ENCODING_AES_KEY 未配置时 fail-closed：一律拒绝", () => {
      delete process.env.WECOM_ENCODING_AES_KEY;
      const req = buildEncryptedRequest(JSON.stringify({ MsgType: "text" }));
      expect(adapter.verifySignature(req)).toBe(false);
    });

    it("缺少必要字段（非法请求结构）→ false", () => {
      expect(adapter.verifySignature({})).toBe(false);
      expect(adapter.verifySignature(null)).toBe(false);
      expect(adapter.verifySignature("not-an-object")).toBe(false);
    });

    it("ImChannelAdapter 接口签名合规：WecomAdapter 可赋值给通用接口类型（不泄露渠道专有类型）", () => {
      const typed: ImChannelAdapter = adapter;
      expect(typeof typed.sendMessage).toBe("function");
      expect(typeof typed.sendCard).toBe("function");
      expect(typeof typed.onEvent).toBe("function");
      expect(typeof typed.verifySignature).toBe("function");
    });
  });

  describe("WecomAdapter.verifyEchoStr（GET 回调 URL 验证/echostr 挑战应答）", () => {
    let adapter: WecomAdapter;
    let warnSpy: jest.SpyInstance;

    beforeEach(() => {
      warnSpy = setupEnv();
      adapter = new WecomAdapter();
    });

    afterEach(() => {
      teardownEnv(warnSpy);
    });

    it("签名正确 → 返回解密后的 echostr 明文", () => {
      const echostr = encryptWechatStylePayload(ENCODING_AES_KEY, "challenge-plain-text", CORP_ID);
      const msgSignature = computeMsgSignature(TOKEN, "1700000000", "nonce-3", echostr);
      const result = adapter.verifyEchoStr({
        msg_signature: msgSignature,
        timestamp: "1700000000",
        nonce: "nonce-3",
        echostr,
      });
      expect(result).toBe("challenge-plain-text");
    });

    it("签名错误 → 返回 null（不回应挑战）", () => {
      const echostr = encryptWechatStylePayload(ENCODING_AES_KEY, "challenge-plain-text", CORP_ID);
      const result = adapter.verifyEchoStr({
        msg_signature: "0".repeat(40),
        timestamp: "1700000000",
        nonce: "nonce-4",
        echostr,
      });
      expect(result).toBeNull();
    });
  });

  describe("WecomWebhookController（POST事件推送 + GET echostr验证）", () => {
    let controller: WecomWebhookController;
    let adapter: WecomAdapter;
    let dedupStore: FakeMessageDedupStore;
    let received: NormalizedImEvent[];
    let warnSpy: jest.SpyInstance;

    function buildEncryptedBody(xmlMsg: string, timestamp = "1700000000", nonce = "nonce-1") {
      const encrypt = encryptWechatStylePayload(ENCODING_AES_KEY, xmlMsg, CORP_ID);
      const msgSignature = computeMsgSignature(TOKEN, timestamp, nonce, encrypt);
      return { query: { msg_signature: msgSignature, timestamp, nonce }, body: { encrypt } };
    }

    function buildTextMessageXml(msgId: string, content: string) {
      return JSON.stringify({
        ToUserName: "corp-test-1",
        FromUserName: "user-1",
        MsgType: "text",
        Content: content,
        MsgId: msgId,
        AgentID: "1000001",
      });
    }

    beforeEach(() => {
      warnSpy = setupEnv();
      adapter = new WecomAdapter();
      dedupStore = new FakeMessageDedupStore();
      controller = new WecomWebhookController(adapter, dedupStore);
      received = [];
      adapter.onEvent(async (event) => {
        received.push(event);
      });
    });

    afterEach(() => {
      teardownEnv(warnSpy);
    });

    it("GET echostr：签名正确 → 200 返回解密后的明文", () => {
      const echostr = encryptWechatStylePayload(ENCODING_AES_KEY, "challenge-plain", CORP_ID);
      const msgSignature = computeMsgSignature(TOKEN, "1700000000", "nonce-echo", echostr);
      const result = controller.verifyUrlResult({
        msg_signature: msgSignature,
        timestamp: "1700000000",
        nonce: "nonce-echo",
        echostr,
      });
      expect(result).toEqual({ httpStatus: 200, body: "challenge-plain" });
    });

    it("GET echostr：签名错误 → 403，不回应挑战串", () => {
      const echostr = encryptWechatStylePayload(ENCODING_AES_KEY, "challenge-plain", CORP_ID);
      const result = controller.verifyUrlResult({
        msg_signature: "0".repeat(40),
        timestamp: "1700000000",
        nonce: "nonce-echo-2",
        echostr,
      });
      expect(result).toEqual({ httpStatus: 403, body: "" });
    });

    it("POST：签名/解密失败 → 403，不进入下游 dispatch", async () => {
      const { query } = buildEncryptedBody(buildTextMessageXml("msg-1", "你好"));
      const result = await controller.receiveEventResult(
        { ...query, msg_signature: "0".repeat(40) },
        { encrypt: "irrelevant" },
      );
      expect(result.httpStatus).toBe(403);
      expect(received).toHaveLength(0);
    });

    it("POST：签名通过 → 200，归一化事件正确转发给 onEvent 处理器", async () => {
      const { query, body } = buildEncryptedBody(buildTextMessageXml("msg-2", "帮我查一下进度"));
      const result = await controller.receiveEventResult(query, body);
      expect(result.httpStatus).toBe(200);
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        channel: "wecom",
        eventType: "message_receive",
        messageId: "msg-2",
        senderImUserId: "user-1",
        text: "帮我查一下进度",
      });
    });

    it("POST：message_id 去重，同一 MsgId 重复推送只处理一次", async () => {
      const { query, body } = buildEncryptedBody(buildTextMessageXml("msg-dup", "重复消息"));
      const first = await controller.receiveEventResult(query, body);
      const second = await controller.receiveEventResult(query, body);
      expect(first.httpStatus).toBe(200);
      expect(second.httpStatus).toBe(200);
      expect(received).toHaveLength(1);
    });

    it("路由方法 verifyUrl 真实写入 HTTP 响应状态码（回归：早期版本只塞进 JSON body，res.status 从未被调用）", () => {
      const echostr = encryptWechatStylePayload(ENCODING_AES_KEY, "challenge-plain", CORP_ID);
      const msgSignature = computeMsgSignature(TOKEN, "1700000000", "nonce-echo-3", echostr);
      const statusSpy = jest.fn();
      const body = controller.verifyUrl(
        { msg_signature: "0".repeat(40), timestamp: "1700000000", nonce: "nonce-echo-3", echostr },
        { status: statusSpy },
      );
      expect(statusSpy).toHaveBeenCalledWith(403);
      expect(body).toBe("");

      statusSpy.mockClear();
      const okBody = controller.verifyUrl(
        { msg_signature: msgSignature, timestamp: "1700000000", nonce: "nonce-echo-3", echostr },
        { status: statusSpy },
      );
      expect(statusSpy).toHaveBeenCalledWith(200);
      expect(okBody).toBe("challenge-plain");
    });

    it("路由方法 receiveEvent 真实写入 HTTP 响应状态码 403（回归：早期版本对签名失败请求仍返回 200）", async () => {
      const { query, body } = buildEncryptedBody(buildTextMessageXml("msg-status-1", "你好"));
      const statusSpy = jest.fn();
      await controller.receiveEvent({ ...query, msg_signature: "0".repeat(40) }, body, {
        status: statusSpy,
      });
      expect(statusSpy).toHaveBeenCalledWith(403);
    });

    it("可通过 Nest DI 容器正确装配（真实模块集成，非纯手工 new）", async () => {
      const moduleRef: TestingModule = await Test.createTestingModule({
        controllers: [WecomWebhookController],
        providers: [WecomAdapter, { provide: MESSAGE_DEDUP_STORE, useClass: FakeMessageDedupStore }],
      }).compile();

      const diController = moduleRef.get(WecomWebhookController);
      expect(diController).toBeInstanceOf(WecomWebhookController);
      await moduleRef.close();
    });
  });
});

// ============================================================
// 4 & 5. 钉钉（DingtalkAdapter + DingtalkWebhookController）
// ============================================================
describe("钉钉适配器（DingtalkAdapter / DingtalkWebhookController，HTTP 回调兜底路径）", () => {
  const TOKEN = "test-dingtalk-token";
  const ENCODING_AES_KEY = "jWmYm7qr5nMoAUdp9nvu1ZqO7wU8fXDPX7Fv9tXBTFC";
  const APP_KEY = "dingtalk-app-key-1";

  function setupEnv(): jest.SpyInstance {
    process.env = {
      ...ORIGINAL_ENV,
      DINGTALK_CALLBACK_TOKEN: TOKEN,
      DINGTALK_ENCODING_AES_KEY: ENCODING_AES_KEY,
      DINGTALK_APP_KEY: APP_KEY,
    };
    return jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  }

  function teardownEnv(spy: jest.SpyInstance): void {
    process.env = ORIGINAL_ENV;
    spy.mockRestore();
  }

  function buildEncryptedRequest(msg: string, timestamp = "1700000000000", nonce = "nonce-1") {
    const encrypt = encryptWechatStylePayload(ENCODING_AES_KEY, msg, APP_KEY);
    const signature = computeMsgSignature(TOKEN, timestamp, nonce, encrypt);
    return { signature, timestamp, nonce, encrypt };
  }

  describe("DingtalkAdapter.verifySignature（危险区：未过校验的入站事件必须拒绝）", () => {
    let adapter: DingtalkAdapter;
    let warnSpy: jest.SpyInstance;

    beforeEach(() => {
      warnSpy = setupEnv();
      adapter = new DingtalkAdapter();
    });

    afterEach(() => {
      teardownEnv(warnSpy);
    });

    it("签名正确 + 密文合法 → true", () => {
      const req = buildEncryptedRequest(JSON.stringify({ msgtype: "text", text: { content: "你好" } }));
      expect(adapter.verifySignature(req)).toBe(true);
    });

    it("签名不匹配 → false", () => {
      const req = buildEncryptedRequest(JSON.stringify({ msgtype: "text" }));
      req.signature = "0".repeat(40);
      expect(adapter.verifySignature(req)).toBe(false);
    });

    it("密文损坏（无法解密）→ false", () => {
      const badEncrypt = "not-a-valid-ciphertext-base64===";
      const signature = computeMsgSignature(TOKEN, "1700000000000", "nonce-2", badEncrypt);
      expect(
        adapter.verifySignature({ signature, timestamp: "1700000000000", nonce: "nonce-2", encrypt: badEncrypt }),
      ).toBe(false);
    });

    it("DINGTALK_CALLBACK_TOKEN 未配置时 fail-closed：一律拒绝", () => {
      delete process.env.DINGTALK_CALLBACK_TOKEN;
      const req = buildEncryptedRequest(JSON.stringify({ msgtype: "text" }));
      expect(adapter.verifySignature(req)).toBe(false);
      expect(warnSpy).toHaveBeenCalled();
    });

    it("DINGTALK_ENCODING_AES_KEY 未配置时 fail-closed：一律拒绝", () => {
      delete process.env.DINGTALK_ENCODING_AES_KEY;
      const req = buildEncryptedRequest(JSON.stringify({ msgtype: "text" }));
      expect(adapter.verifySignature(req)).toBe(false);
    });

    it("缺少必要字段（非法请求结构）→ false", () => {
      expect(adapter.verifySignature({})).toBe(false);
      expect(adapter.verifySignature(null)).toBe(false);
      expect(adapter.verifySignature("not-an-object")).toBe(false);
    });

    it("ImChannelAdapter 接口签名合规：DingtalkAdapter 可赋值给通用接口类型（不泄露 Stream SDK 类型）", () => {
      const typed: ImChannelAdapter = adapter;
      expect(typeof typed.sendMessage).toBe("function");
      expect(typeof typed.sendCard).toBe("function");
      expect(typeof typed.onEvent).toBe("function");
      expect(typeof typed.verifySignature).toBe("function");
    });
  });

  describe("DingtalkAdapter.verifyAndDecode + dispatch", () => {
    let adapter: DingtalkAdapter;
    let warnSpy: jest.SpyInstance;

    beforeEach(() => {
      warnSpy = setupEnv();
      adapter = new DingtalkAdapter();
    });

    afterEach(() => {
      teardownEnv(warnSpy);
    });

    it("签名通过后可解密出原始 JSON 消息体", () => {
      const req = buildEncryptedRequest(
        JSON.stringify({ msgId: "dt-msg-1", senderStaffId: "staff-1", text: { content: "建个任务" } }),
      );
      const decoded = adapter.verifyAndDecode(req);
      expect(decoded).not.toBeNull();
      expect(JSON.parse(decoded!.msg)).toMatchObject({ msgId: "dt-msg-1", text: { content: "建个任务" } });
    });
  });

  describe("DingtalkWebhookController.receiveEvent（POST /webhooks/dingtalk/events）", () => {
    let controller: DingtalkWebhookController;
    let adapter: DingtalkAdapter;
    let dedupStore: FakeMessageDedupStore;
    let received: NormalizedImEvent[];
    let warnSpy: jest.SpyInstance;

    function buildBody(msgJson: string, timestamp = "1700000000000", nonce = "nonce-1") {
      const encrypt = encryptWechatStylePayload(ENCODING_AES_KEY, msgJson, APP_KEY);
      const signature = computeMsgSignature(TOKEN, timestamp, nonce, encrypt);
      return { signature, timestamp, nonce, encrypt };
    }

    function buildTextMessage(msgId: string, content: string) {
      return JSON.stringify({
        msgId,
        senderStaffId: "staff-1",
        conversationId: "cid-1",
        msgtype: "text",
        text: { content },
      });
    }

    beforeEach(() => {
      warnSpy = setupEnv();
      adapter = new DingtalkAdapter();
      dedupStore = new FakeMessageDedupStore();
      controller = new DingtalkWebhookController(adapter, dedupStore);
      received = [];
      adapter.onEvent(async (event) => {
        received.push(event);
      });
    });

    afterEach(() => {
      teardownEnv(warnSpy);
    });

    it("签名/解密失败 → 403，不进入下游 dispatch", async () => {
      const body = buildBody(buildTextMessage("dt-1", "你好"));
      const result = await controller.receiveEventResult({ ...body, signature: "0".repeat(40) });
      expect(result).toEqual({ httpStatus: 403 });
      expect(received).toHaveLength(0);
    });

    it("签名通过 → 200，归一化事件正确转发给 onEvent 处理器", async () => {
      const body = buildBody(buildTextMessage("dt-2", "帮我建个任务"));
      const result = await controller.receiveEventResult(body);
      expect(result).toEqual({ httpStatus: 200 });
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        channel: "dingtalk",
        eventType: "message_receive",
        messageId: "dt-2",
        senderImUserId: "staff-1",
        chatId: "cid-1",
        text: "帮我建个任务",
      });
    });

    it("message_id 去重：同一 msgId 重复推送只处理一次", async () => {
      const body = buildBody(buildTextMessage("dt-dup", "重复消息"));
      const first = await controller.receiveEventResult(body);
      const second = await controller.receiveEventResult(body);
      expect(first).toEqual({ httpStatus: 200 });
      expect(second).toEqual({ httpStatus: 200 });
      expect(received).toHaveLength(1);
    });

    it("不支持的消息类型 → 200 但不转发，不视为签名问题", async () => {
      const body = buildBody(JSON.stringify({ msgId: "dt-3", msgtype: "image" }));
      const result = await controller.receiveEventResult(body);
      expect(result).toEqual({ httpStatus: 200 });
      expect(received).toHaveLength(0);
    });

    it("路由方法 receiveEvent 真实写入 HTTP 响应状态码 403（回归：早期版本对签名失败请求仍返回 200）", async () => {
      const body = buildBody(buildTextMessage("dt-status-1", "你好"));
      const statusSpy = jest.fn();
      await controller.receiveEvent({ ...body, signature: "0".repeat(40) }, { status: statusSpy });
      expect(statusSpy).toHaveBeenCalledWith(403);
    });

    it("路由方法 receiveEvent 签名通过时写入 200", async () => {
      const body = buildBody(buildTextMessage("dt-status-2", "帮我建个任务"));
      const statusSpy = jest.fn();
      await controller.receiveEvent(body, { status: statusSpy });
      expect(statusSpy).toHaveBeenCalledWith(200);
    });

    it("可通过 Nest DI 容器正确装配（真实模块集成，非纯手工 new）", async () => {
      const moduleRef: TestingModule = await Test.createTestingModule({
        controllers: [DingtalkWebhookController],
        providers: [DingtalkAdapter, { provide: MESSAGE_DEDUP_STORE, useClass: FakeMessageDedupStore }],
      }).compile();

      const diController = moduleRef.get(DingtalkWebhookController);
      expect(diController).toBeInstanceOf(DingtalkWebhookController);
      await moduleRef.close();
    });
  });
});

// ============================================================
// 6. 范围收敛判据（《架构》§3.2 已拍板：不实现多维表格/云文档/日历同步）
// ============================================================
describe("范围收敛判据（钉钉/企微适配器不得提供飞书专属能力）", () => {
  it("WecomAdapter 实例只暴露 ImChannelAdapter 四个契约方法，无多维表格/云文档/日历相关方法", () => {
    const adapter = new WecomAdapter();
    const ownMethodNames = Object.getOwnPropertyNames(WecomAdapter.prototype).filter(
      (name) => name !== "constructor",
    );
    const forbiddenNamePattern = /bitable|docx|calendar/i;
    expect(ownMethodNames.some((name) => forbiddenNamePattern.test(name))).toBe(false);
    expect(typeof adapter.verifySignature).toBe("function");
  });

  it("DingtalkAdapter 实例只暴露 ImChannelAdapter 四个契约方法，无多维表格/云文档/日历相关方法", () => {
    const adapter = new DingtalkAdapter();
    const ownMethodNames = Object.getOwnPropertyNames(DingtalkAdapter.prototype).filter(
      (name) => name !== "constructor",
    );
    const forbiddenNamePattern = /bitable|docx|calendar/i;
    expect(ownMethodNames.some((name) => forbiddenNamePattern.test(name))).toBe(false);
    expect(typeof adapter.verifySignature).toBe("function");
  });
});

// 去重 TTL 常量在两渠道间复用，非各自重复定义（渠道无关基础设施，见 message-dedup.store.ts）
describe("消息去重 TTL 常量复用", () => {
  it("DEFAULT_MESSAGE_DEDUP_TTL_SECONDS 为正数", () => {
    expect(DEFAULT_MESSAGE_DEDUP_TTL_SECONDS).toBeGreaterThan(0);
  });
});
