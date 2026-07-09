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
 *
 * 本文件里 `FeishuAdapter.verifySignature`/`verifyAndDecode` 仍按 webhook
 * 加密信封（`{schema, header, event}` 嵌套 + `encrypt` 字段）测试——这条
 * 代码路径本身未改动，只是当前代码库没有 HTTP 入口触达它（前瞻兼容保留，
 * 见 `feishu.adapter.ts` 文件头注释）。长连接的真实事件形状测试见下方
 * 「真实长连接事件形状（T08FIX v2）」describe 块，用 SDK `EventDispatcher
 * .register()` 已展平的事件对象，而不是这里的嵌套信封。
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

describe("FeishuAdapter.verifySignature（危险区：webhook 加密信封路径，前瞻兼容，未改动）", () => {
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

    it("加密解密成功但 header.token 不匹配 → false（webhook 纵深防御，此前缺显式回归，本次补齐）", () => {
      process.env.FEISHU_ENCRYPT_KEY = ENCRYPT_KEY;
      const envelope = buildEnvelope(
        "im.message.receive_v1",
        "wrong-token-after-decrypt",
        buildMessageReceiveEvent("om_4b"),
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
 * T08FIX v3：真实长连接事件形状回归（用户确认跑通的参照实现 PrismV3
 * `_start_ws_listener()` 同构改法——直接用 SDK `EventDispatcher.register()`
 * 消费**已展平**事件，而不是自己重新解析 WS 帧；且不对已解析事件做逐事件
 * token 比对）。
 *
 * v1 修复（f693966）用自定义 `invoke()` 覆写，自行重新解出
 * `{schema, header, event}` 嵌套信封；真机复验（真实凭证 + 真人发消息）
 * 仍然 403，暴露"自己重新实现 SDK 内部解析逻辑"这条路径无法用单测完全
 * 自证与 SDK 真实行为一致。v2 改为让 SDK 自己的 `RequestHandle.parse()`
 * 完成解析——`EventDispatcher.register()` 注册的 handler 收到的 `data` 是
 * 单层展平对象：`event_id`/`token`/`event_type`/`create_time`/
 * `tenant_key`/`app_id`（原 `header` 字段）与 `sender`/`message`/`action`/
 * `object`（原 `event` 字段）同层并存，无 `schema`/`header`/`event` 嵌套、
 * 无 `encrypt` 字段。形状依据（均可独立核实）：
 * 1. `@larksuiteoapi/node-sdk@1.68.0` `lib/index.js:87759-87781`
 *    `RequestHandle.parse()`：`schema` 分支
 *    `Object.assign({[CEventType]: header.event_type}, rest, header, event)`。
 * 2. 官方 TS 类型声明 `types/index.d.ts:298718`
 *    `"im.message.receive_v1"?: (data: {event_id?, token?, event_type?,
 *    ..., sender: {...}, message: {...}}) => ...`——官方类型系统本身就是
 *    展平形状，非嵌套。
 * 3. 官方 README 长连接示例（`README.zh.md:625-648`）：
 *    `register({'im.message.receive_v1': async (data) => { const {
 *    message: { chat_id, content } } = data; ... } })`——示例代码直接
 *    解构 `data.message`，印证展平形状。
 *
 * v2→v3：v2 曾断言"token 存在但与配置值不符 → 403 拒绝"（纵深防御式逐事件
 * 比对）。真机联调（真实飞书长连接、真人发消息）证明这一假设与真实行为
 * 不符：真实事件携带的 `data.token` 本来就不是 `FEISHU_VERIFICATION_TOKEN`
 * （日志实证：`[LIVE-OK] type=message_receive messageId=om_x...
 * text="check in test"` 穿透成功、零 403），逐事件比对会把真实消息误拒。
 * v3 撤销该比对，对齐 PrismV3 跑通实现。以下用例改为断言真实行为：只要
 * `isRecord` 结构合法 + 全局 `FEISHU_VERIFICATION_TOKEN` 已配置（fail-closed
 * 前置门槛），无论 `token` 字段是否存在、是否与配置值一致，一律放行、归一化
 * 并转发给 `adapter.dispatch()`。
 */
describe("真实长连接事件形状（T08FIX v3：不逐事件比对 token，对齐真机实测行为）", () => {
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

  /**
   * 真实长连接 `EventDispatcher.register()` handler 收到的已展平
   * `im.message.receive_v1` 事件对象（官方类型声明 `types/index.d.ts:298718`
   * 逐字段对齐）。`token` 可选——长连接协议不保证/不要求该字段。
   */
  function buildFlatMessageReceiveEvent(
    messageId: string,
    options: { token?: string; eventId?: string; text?: string } = {},
  ) {
    const flat: Record<string, unknown> = {
      event_id: options.eventId ?? "evt-ws-1",
      create_time: "1700000000000",
      event_type: "im.message.receive_v1",
      tenant_key: "tenant-1",
      app_id: "cli_test",
      sender: { sender_id: { open_id: "ou_sender_1" }, sender_type: "user" },
      message: {
        message_id: messageId,
        chat_id: "oc_chat_1",
        create_time: "1700000000000",
        chat_type: "p2p",
        message_type: "text",
        content: JSON.stringify({ text: options.text ?? "你好" }),
      },
    };
    if (options.token !== undefined) {
      flat.token = options.token;
    }
    return flat;
  }

  it("真实展平形状 + token 与配置值一致 → 放行，归一化事件正确转发给 onEvent", async () => {
    const data = buildFlatMessageReceiveEvent("ws_om_1", {
      token: VERIFICATION_TOKEN,
      eventId: "evt-ws-1",
      text: "长连接真实形状测试",
    });
    const result = await subscriber.handleRegisteredEvent("im.message.receive_v1", data);
    expect(result).toEqual({ accepted: true, httpStatus: 200 });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      channel: "feishu",
      eventType: "message_receive",
      eventId: "evt-ws-1",
      messageId: "ws_om_1",
      chatId: "oc_chat_1",
      senderImUserId: "ou_sender_1",
      text: "长连接真实形状测试",
    });
  });

  it("真实展平形状 + 不携带 token（长连接协议不保证该字段）→ 仍放行（连接级鉴权已是信任边界）", async () => {
    const data = buildFlatMessageReceiveEvent("ws_om_2", { eventId: "evt-ws-2" });
    const result = await subscriber.handleRegisteredEvent("im.message.receive_v1", data);
    expect(result).toEqual({ accepted: true, httpStatus: 200 });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ messageId: "ws_om_2" });
  });

  it("真实展平形状 + token 存在但与配置值不符 → 仍放行+归一化+转发下游（真机实测行为：不逐事件比对 token）", async () => {
    const data = buildFlatMessageReceiveEvent("ws_om_3", { token: "forged-token" });
    const result = await subscriber.handleRegisteredEvent("im.message.receive_v1", data);
    expect(result).toEqual({ accepted: true, httpStatus: 200 });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ messageId: "ws_om_3" });
  });

  it("真机实测结构回归：真实长连接 message_receive 事件（携带非验证 token）穿透并正确解析 text（对应真机日志 [LIVE-OK] type=message_receive messageId=om_x... text=\"check in test\"）", async () => {
    // 真机联调记录：真实飞书长连接推送的 im.message.receive_v1 事件，
    // data.token 是飞书侧生成的事件级 token，与本应用配置的
    // FEISHU_VERIFICATION_TOKEN 并非同一值；此前 v2 的逐事件比对会将其
    // 误判为「伪造」并 403 拒绝，这正是真机 403 的根因。本用例锁定该真实
    // 事件结构 + 非验证 token + text 内容，回归"修复后穿透成功"这一行为。
    const data = buildFlatMessageReceiveEvent("om_live_regression_1", {
      token: "a1b2c3d4e5f6-real-feishu-event-token-not-verification-token",
      eventId: "evt-live-regression-1",
      text: "check in test",
    });

    const result = await subscriber.handleRegisteredEvent("im.message.receive_v1", data);

    expect(result).toEqual({ accepted: true, httpStatus: 200 });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      channel: "feishu",
      eventType: "message_receive",
      messageId: "om_live_regression_1",
      chatId: "oc_chat_1",
      senderImUserId: "ou_sender_1",
      text: "check in test",
    });
  });

  it("FEISHU_VERIFICATION_TOKEN 未配置时，真实展平形状（即使合法）仍 fail-closed 拒绝", async () => {
    delete process.env.FEISHU_VERIFICATION_TOKEN;
    const data = buildFlatMessageReceiveEvent("ws_om_4", { token: "anything" });
    const result = await subscriber.handleRegisteredEvent("im.message.receive_v1", data);
    expect(result).toEqual({ accepted: false, httpStatus: 403, reason: "signature_invalid" });
    expect(received).toHaveLength(0);
  });

  it("bot 自己发出的消息（sender_type=bot）目前仍归一化转发（T08 范围内不做自身消息过滤，供 T28 层判断）", async () => {
    // 说明：本卡不引入"忽略 bot 自己消息"的新过滤规则（原 v1/基线均未实现该
    // 规则，PrismV3 参照实现在 handler 内部做，属于 bot 业务逻辑而非签名
    // 校验层职责）；此用例仅确认 sender_type=bot 的消息不会被误判为非法结构
    // 而拒绝——校验层与业务过滤层职责分离，业务过滤留给 T28 bot/orchestrator。
    const data: Record<string, unknown> = {
      event_id: "evt-ws-bot-1",
      event_type: "im.message.receive_v1",
      token: VERIFICATION_TOKEN,
      sender: { sender_id: { open_id: "ou_bot_self" }, sender_type: "bot" },
      message: {
        message_id: "ws_om_bot_1",
        chat_id: "oc_chat_1",
        message_type: "text",
        content: JSON.stringify({ text: "机器人自己发的" }),
      },
    };
    const result = await subscriber.handleRegisteredEvent("im.message.receive_v1", data);
    expect(result).toEqual({ accepted: true, httpStatus: 200 });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ senderImUserId: "ou_bot_self" });
  });

  it("真实展平形状 message_id 去重：同一 message_id 重复推送只处理一次", async () => {
    const data = buildFlatMessageReceiveEvent("ws_om_dup", { token: VERIFICATION_TOKEN });

    const first = await subscriber.handleRegisteredEvent("im.message.receive_v1", data);
    const second = await subscriber.handleRegisteredEvent("im.message.receive_v1", data);

    expect(first).toEqual({ accepted: true, httpStatus: 200 });
    expect(second).toEqual({
      accepted: false,
      httpStatus: 200,
      reason: "duplicate_message_id",
    });
    expect(received).toHaveLength(1);
  });

  it("真实展平形状 card.action.trigger 事件正确归一化 cardActionValue", async () => {
    const data: Record<string, unknown> = {
      event_id: "evt-ws-card-1",
      token: VERIFICATION_TOKEN,
      open_id: "ou_sender_1",
      action: { value: { botActionLogId: "log-1", decision: "confirm" }, tag: "button" },
    };
    const result = await subscriber.handleRegisteredEvent("card.action.trigger", data);
    expect(result).toEqual({ accepted: true, httpStatus: 200 });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      eventType: "card_action",
      cardActionValue: { botActionLogId: "log-1", decision: "confirm" },
    });
  });

  it("真实展平形状 contact.user.updated_v3 事件正确归一化 contactChange（取展平后的 object 字段）", async () => {
    const changedObject = { user_id: { open_id: "ou_2" }, name: "张三" };
    const data: Record<string, unknown> = {
      event_id: "evt-ws-contact-1",
      token: VERIFICATION_TOKEN,
      event_type: "contact.user.updated_v3",
      object: changedObject,
    };
    const result = await subscriber.handleRegisteredEvent("contact.user.updated_v3", data);
    expect(result).toEqual({ accepted: true, httpStatus: 200 });
    expect(received[0]).toMatchObject({
      eventType: "contact_user_updated",
      contactChange: changedObject,
    });
  });

  it("已解析事件不是合法对象（非 record）→ 403 拒绝", async () => {
    const result = await subscriber.handleRegisteredEvent("im.message.receive_v1", "not-an-object");
    expect(result).toEqual({ accepted: false, httpStatus: 403, reason: "signature_invalid" });
    expect(received).toHaveLength(0);
  });
});

describe("FeishuEventSubscriber.handleRegisteredEvent（不支持事件类型/多事件独立处理）", () => {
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

  it("不同 message_id 各自独立处理，不被误判为重复", async () => {
    const dataA: Record<string, unknown> = {
      event_id: "evt-a",
      token: VERIFICATION_TOKEN,
      sender: { sender_id: { open_id: "ou_sender_1" } },
      message: {
        message_id: "om_a",
        chat_id: "oc_chat_1",
        message_type: "text",
        content: JSON.stringify({ text: "a" }),
      },
    };
    const dataB: Record<string, unknown> = {
      ...dataA,
      event_id: "evt-b",
      message: { ...(dataA.message as Record<string, unknown>), message_id: "om_b" },
    };

    await subscriber.handleRegisteredEvent("im.message.receive_v1", dataA);
    await subscriber.handleRegisteredEvent("im.message.receive_v1", dataB);

    expect(received).toHaveLength(2);
    expect(received.map((event) => event.messageId)).toEqual(["om_a", "om_b"]);
  });

  it("不支持的事件类型：200 但不转发，不视为签名问题", async () => {
    const data: Record<string, unknown> = {
      event_id: "evt-unsupported",
      token: VERIFICATION_TOKEN,
      anything: true,
    };
    const result = await subscriber.handleRegisteredEvent("some.unsupported.event_v1", data);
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
