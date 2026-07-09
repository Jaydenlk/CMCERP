import "reflect-metadata";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { Logger } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import type { ImChannelAdapter, NormalizedImEvent } from "./im-channel-adapter.interface";
import { ImGatewayModule } from "./im-gateway.module";
import type { MessageDedupStore } from "./message-dedup.store";
import { FeishuAdapter } from "./feishu/feishu.adapter";
import { FeishuEventSubscriber } from "./feishu/feishu-event-subscriber";

const ORIGINAL_ENV = process.env;
const VERIFICATION_TOKEN = "test-verification-token";
const ENCRYPT_KEY = "test-encrypt-key";

/**
 * 按 `AESCipher.decrypt()` 的逆运算手工构造合法密文（AES-256-CBC，
 * key = sha256(encryptKey)，iv = 结果 base64 解码后的前 16 字节），
 * 用真实加解密算法验证 `FeishuAdapter.verifySignature()`，不 mock 加密逻辑本身。
 * 算法与 SDK 内 `AESCipher` 实现完全一致（详见任务交付报告"关键决定"引用来源）。
 */
function encryptForFeishu(encryptKey: string, plainJson: string): string {
  const key = createHash("sha256").update(encryptKey).digest();
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  const encrypted = Buffer.concat([cipher.update(plainJson, "utf8"), cipher.final()]);
  return Buffer.concat([iv, encrypted]).toString("base64");
}

function buildEnvelope(eventType: string, token: string, event: unknown, eventId = "evt-1") {
  return {
    schema: "2.0",
    header: {
      event_id: eventId,
      token,
      create_time: "1700000000000",
      event_type: eventType,
      tenant_key: "tenant-1",
      app_id: "cli_test",
    },
    event,
  };
}

function buildMessageReceiveEvent(messageId: string, text = "你好") {
  return {
    sender: { sender_id: { open_id: "ou_sender_1" }, sender_type: "user" },
    message: {
      message_id: messageId,
      chat_id: "oc_chat_1",
      create_time: "1700000000000",
      chat_type: "p2p",
      message_type: "text",
      content: JSON.stringify({ text }),
    },
  };
}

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

/** 两个 describe 块共用的环境搭建：设置校验 Token、清空加密 Key、屏蔽预期内的 warn 日志噪音 */
function setupFeishuTestEnv(): jest.SpyInstance {
  process.env = { ...ORIGINAL_ENV, FEISHU_VERIFICATION_TOKEN: VERIFICATION_TOKEN };
  delete process.env.FEISHU_ENCRYPT_KEY;
  return jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
}

function teardownFeishuTestEnv(warnSpy: jest.SpyInstance): void {
  process.env = ORIGINAL_ENV;
  warnSpy.mockRestore();
}

describe("FeishuAdapter.verifySignature（危险区：未过校验的入站事件必须拒绝）", () => {
  let adapter: FeishuAdapter;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = setupFeishuTestEnv();
    adapter = new FeishuAdapter();
  });

  afterEach(() => {
    teardownFeishuTestEnv(warnSpy);
  });

  describe("通过路径", () => {
    it("未加密 + token 正确 → true", () => {
      const envelope = buildEnvelope(
        "im.message.receive_v1",
        VERIFICATION_TOKEN,
        buildMessageReceiveEvent("om_1"),
      );
      expect(adapter.verifySignature(envelope)).toBe(true);
    });

    it("加密（真实 AES-256-CBC 往返）+ token 正确 → true", () => {
      process.env.FEISHU_ENCRYPT_KEY = ENCRYPT_KEY;
      const envelope = buildEnvelope(
        "im.message.receive_v1",
        VERIFICATION_TOKEN,
        buildMessageReceiveEvent("om_2"),
      );
      const encrypt = encryptForFeishu(ENCRYPT_KEY, JSON.stringify(envelope));
      expect(adapter.verifySignature({ encrypt })).toBe(true);
    });
  });

  describe("失败路径", () => {
    it("token 不匹配 → false", () => {
      const envelope = buildEnvelope(
        "im.message.receive_v1",
        "wrong-token",
        buildMessageReceiveEvent("om_3"),
      );
      expect(adapter.verifySignature(envelope)).toBe(false);
    });

    it("加密但密文损坏（无法解密）→ false", () => {
      process.env.FEISHU_ENCRYPT_KEY = ENCRYPT_KEY;
      expect(adapter.verifySignature({ encrypt: "not-valid-base64-ciphertext====" })).toBe(false);
    });

    it("加密但缺失 FEISHU_ENCRYPT_KEY（无法解密）→ false", () => {
      delete process.env.FEISHU_ENCRYPT_KEY;
      const envelope = buildEnvelope(
        "im.message.receive_v1",
        VERIFICATION_TOKEN,
        buildMessageReceiveEvent("om_4"),
      );
      const encrypt = encryptForFeishu(ENCRYPT_KEY, JSON.stringify(envelope));
      expect(adapter.verifySignature({ encrypt })).toBe(false);
    });

    it("缺少 schema/header 结构（非法信封）→ false", () => {
      expect(adapter.verifySignature({ foo: "bar" })).toBe(false);
      expect(adapter.verifySignature("not-an-object")).toBe(false);
      expect(adapter.verifySignature(null)).toBe(false);
      expect(adapter.verifySignature(undefined)).toBe(false);
    });

    it("FEISHU_VERIFICATION_TOKEN 未配置时 fail-closed：即使 body 合法也一律拒绝", () => {
      delete process.env.FEISHU_VERIFICATION_TOKEN;
      const envelope = buildEnvelope(
        "im.message.receive_v1",
        "anything",
        buildMessageReceiveEvent("om_5"),
      );
      expect(adapter.verifySignature(envelope)).toBe(false);
      expect(warnSpy).toHaveBeenCalled();
    });
  });

  it("ImChannelAdapter 接口签名合规：FeishuAdapter 可赋值给通用接口类型（不泄露 SDK 类型）", () => {
    const typed: ImChannelAdapter = adapter;
    expect(typeof typed.sendMessage).toBe("function");
    expect(typeof typed.sendCard).toBe("function");
    expect(typeof typed.onEvent).toBe("function");
    expect(typeof typed.verifySignature).toBe("function");
  });
});

/**
 * T08FIX：真实长连接事件形状回归（防 mock 再固化错误假设）。
 *
 * 真实联调（真实飞书凭证起长连接 + 真人发消息）实测暴露：原实现把 webhook
 * 与长连接两种来源事件按同一套规则校验，而真实长连接投递的是**不含
 * `encrypt` 字段**的明文 `{schema:"2.0", header, event}`（`@larksuiteoapi/node-sdk@1.68.0`
 * `lib/index.js` `WSClient.handleEventData()` → `DataCache.mergeData()`
 * 单帧场景 `JSON.parse(帧 payload 字节)` 后原样返回，未经 SDK 自带的
 * `RequestHandle.parse()`/`checkIsEventValidated()`；官方 `README.zh.md`
 * 明确"长连接模式...只在建连时进行鉴权，后续事件推送均为明文数据，无需
 * 开发者再处理解密和验签逻辑"）。以下用例专门构造这一真实形状（不携带
 * `encrypt`，且额外覆盖 `header.token` 缺失的情况——长连接协议不保证/
 * 不要求该字段），断言合法来源放行、伪造/篡改来源仍 403 拒绝。
 */
describe("真实长连接事件形状（T08FIX：无 encrypt 信封 + header.token 可能缺失）", () => {
  let adapter: FeishuAdapter;
  let dedupStore: FakeMessageDedupStore;
  let subscriber: FeishuEventSubscriber;
  let received: NormalizedImEvent[];
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = setupFeishuTestEnv();
    adapter = new FeishuAdapter();
    dedupStore = new FakeMessageDedupStore();
    subscriber = new FeishuEventSubscriber(adapter, dedupStore);
    received = [];
    adapter.onEvent(async (event) => {
      received.push(event);
    });
  });

  afterEach(() => {
    teardownFeishuTestEnv(warnSpy);
  });

  /** 真实长连接明文信封：无 `encrypt` 字段，`header` 可选携带 `token` */
  function buildLongConnectionEnvelope(
    eventType: string,
    event: unknown,
    options: { token?: string; eventId?: string } = {},
  ) {
    const header: Record<string, unknown> = {
      event_id: options.eventId ?? "evt-ws-1",
      create_time: "1700000000000",
      event_type: eventType,
      tenant_key: "tenant-1",
      app_id: "cli_test",
    };
    if (options.token !== undefined) {
      header.token = options.token;
    }
    return { schema: "2.0", header, event };
  }

  it("真实长连接形状 + header.token 与配置值一致 → 放行进下游（FeishuAdapter.verifySignature 层）", () => {
    const envelope = buildLongConnectionEnvelope(
      "im.message.receive_v1",
      buildMessageReceiveEvent("ws_om_1"),
      { token: VERIFICATION_TOKEN },
    );
    expect(adapter.verifySignature(envelope)).toBe(true);
    const decoded = adapter.verifyAndDecode(envelope);
    expect(decoded?.source).toBe("long_connection");
  });

  it("真实长连接形状 + header 不携带 token（长连接协议不保证该字段）→ 仍放行（连接级鉴权已是信任边界）", () => {
    const envelope = buildLongConnectionEnvelope(
      "im.message.receive_v1",
      buildMessageReceiveEvent("ws_om_2"),
    );
    expect(adapter.verifySignature(envelope)).toBe(true);
    const decoded = adapter.verifyAndDecode(envelope);
    expect(decoded?.source).toBe("long_connection");
    expect(decoded?.header.token).toBeUndefined();
  });

  it("真实长连接形状 + header.token 存在但与配置值不符 → 拒绝 403（纵深防御：token 存在时仍比对）", () => {
    const envelope = buildLongConnectionEnvelope(
      "im.message.receive_v1",
      buildMessageReceiveEvent("ws_om_3"),
      { token: "forged-token" },
    );
    expect(adapter.verifySignature(envelope)).toBe(false);
  });

  it("端到端：真实长连接形状（无 token）经 handleRawEvent 放行，归一化事件正确转发给 onEvent", async () => {
    const envelope = buildLongConnectionEnvelope(
      "im.message.receive_v1",
      buildMessageReceiveEvent("ws_om_4", "长连接真实形状测试"),
      { eventId: "evt-ws-4" },
    );
    const result = await subscriber.handleRawEvent(envelope);
    expect(result).toEqual({ accepted: true, httpStatus: 200 });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      channel: "feishu",
      eventType: "message_receive",
      eventId: "evt-ws-4",
      messageId: "ws_om_4",
      text: "长连接真实形状测试",
    });
  });

  it("端到端：真实长连接形状但 token 被篡改 → handleRawEvent 403 拒绝，不转发给下游", async () => {
    const envelope = buildLongConnectionEnvelope(
      "im.message.receive_v1",
      buildMessageReceiveEvent("ws_om_5"),
      { token: "tampered" },
    );
    const result = await subscriber.handleRawEvent(envelope);
    expect(result).toEqual({ accepted: false, httpStatus: 403, reason: "signature_invalid" });
    expect(received).toHaveLength(0);
  });

  it("FEISHU_VERIFICATION_TOKEN 未配置时，真实长连接形状（即使合法）仍 fail-closed 拒绝", () => {
    delete process.env.FEISHU_VERIFICATION_TOKEN;
    const envelope = buildLongConnectionEnvelope(
      "im.message.receive_v1",
      buildMessageReceiveEvent("ws_om_6"),
      { token: "anything" },
    );
    expect(adapter.verifySignature(envelope)).toBe(false);
  });
});

describe("FeishuEventSubscriber.handleRawEvent（签名通过/失败两路径 + message_id 去重只处理一次）", () => {
  let adapter: FeishuAdapter;
  let dedupStore: FakeMessageDedupStore;
  let subscriber: FeishuEventSubscriber;
  let received: NormalizedImEvent[];
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = setupFeishuTestEnv();
    adapter = new FeishuAdapter();
    dedupStore = new FakeMessageDedupStore();
    subscriber = new FeishuEventSubscriber(adapter, dedupStore);
    received = [];
    adapter.onEvent(async (event) => {
      received.push(event);
    });
  });

  afterEach(() => {
    teardownFeishuTestEnv(warnSpy);
  });

  it("签名失败路径：403 拒绝，不转发给下游 onEvent 处理器", async () => {
    const envelope = buildEnvelope(
      "im.message.receive_v1",
      "wrong-token",
      buildMessageReceiveEvent("om_10"),
    );
    const result = await subscriber.handleRawEvent(envelope);
    expect(result).toEqual({ accepted: false, httpStatus: 403, reason: "signature_invalid" });
    expect(received).toHaveLength(0);
  });

  it("签名通过路径：200 接受，归一化事件正确转发给 onEvent 处理器", async () => {
    const envelope = buildEnvelope(
      "im.message.receive_v1",
      VERIFICATION_TOKEN,
      buildMessageReceiveEvent("om_11", "帮我建个任务"),
      "evt-message-1",
    );
    const result = await subscriber.handleRawEvent(envelope);
    expect(result).toEqual({ accepted: true, httpStatus: 200 });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      channel: "feishu",
      eventType: "message_receive",
      eventId: "evt-message-1",
      messageId: "om_11",
      chatId: "oc_chat_1",
      senderImUserId: "ou_sender_1",
      text: "帮我建个任务",
    });
  });

  it("message_id 去重：同一 message_id 重复推送只处理一次", async () => {
    const envelope = buildEnvelope(
      "im.message.receive_v1",
      VERIFICATION_TOKEN,
      buildMessageReceiveEvent("om_dup", "重复消息"),
    );

    const first = await subscriber.handleRawEvent(envelope);
    const second = await subscriber.handleRawEvent(envelope);

    expect(first).toEqual({ accepted: true, httpStatus: 200 });
    expect(second).toEqual({
      accepted: false,
      httpStatus: 200,
      reason: "duplicate_message_id",
    });
    expect(received).toHaveLength(1);
  });

  it("不同 message_id 各自独立处理，不被误判为重复", async () => {
    const envelopeA = buildEnvelope(
      "im.message.receive_v1",
      VERIFICATION_TOKEN,
      buildMessageReceiveEvent("om_a"),
    );
    const envelopeB = buildEnvelope(
      "im.message.receive_v1",
      VERIFICATION_TOKEN,
      buildMessageReceiveEvent("om_b"),
    );

    await subscriber.handleRawEvent(envelopeA);
    await subscriber.handleRawEvent(envelopeB);

    expect(received).toHaveLength(2);
    expect(received.map((event) => event.messageId)).toEqual(["om_a", "om_b"]);
  });

  it("card.action.trigger 事件正确归一化 cardActionValue，且不受 message_id 去重影响", async () => {
    const envelope = buildEnvelope("card.action.trigger", VERIFICATION_TOKEN, {
      open_id: "ou_sender_1",
      token: "card-token-1",
      action: { value: { botActionLogId: "log-1", decision: "confirm" }, tag: "button" },
    });

    const result = await subscriber.handleRawEvent(envelope);
    expect(result).toEqual({ accepted: true, httpStatus: 200 });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      eventType: "card_action",
      cardActionValue: { botActionLogId: "log-1", decision: "confirm" },
    });
  });

  it("contact.user.updated_v3 事件正确归一化 contactChange", async () => {
    const changedEvent = { user_id: { open_id: "ou_2" }, name: "张三" };
    const envelope = buildEnvelope("contact.user.updated_v3", VERIFICATION_TOKEN, changedEvent);

    const result = await subscriber.handleRawEvent(envelope);
    expect(result).toEqual({ accepted: true, httpStatus: 200 });
    expect(received[0]).toMatchObject({
      eventType: "contact_user_updated",
      contactChange: changedEvent,
    });
  });

  it("不支持的事件类型：200 但不转发，不视为签名问题", async () => {
    const envelope = buildEnvelope(
      "some.unsupported.event_v1",
      VERIFICATION_TOKEN,
      { anything: true },
    );
    const result = await subscriber.handleRawEvent(envelope);
    expect(result).toEqual({
      accepted: false,
      httpStatus: 200,
      reason: "unsupported_event_type",
    });
    expect(received).toHaveLength(0);
  });
});

describe("ImGatewayModule 端到端 DI 装配（无真实凭证时安全跳过长连接启动）", () => {
  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("可通过 Nest DI 容器正确装配 FeishuAdapter/FeishuEventSubscriber，且模块销毁不抛错", async () => {
    process.env = { ...ORIGINAL_ENV };
    delete process.env.FEISHU_APP_ID;
    delete process.env.FEISHU_APP_SECRET;
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ImGatewayModule],
    }).compile();

    await moduleRef.init();
    const adapter = moduleRef.get(FeishuAdapter);
    expect(adapter).toBeInstanceOf(FeishuAdapter);

    await moduleRef.close();
    warnSpy.mockRestore();
  });
});
