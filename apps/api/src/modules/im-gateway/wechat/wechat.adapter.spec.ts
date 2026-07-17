// `WechatAdapter` 单测 — `ImChannelAdapter` 四个非可选方法逐一覆盖（同
// `feishu.adapter.ts` 系列既有测试哲学）。用假 Repository（同
// `notification/test-support/fake-notification-db.ts` 既有 `FakeRepo<T>`
// 约定）+ 假协议客户端，不接真实 PG/网络——本文件聚焦 adapter 自身的路由/
// 一次性消费逻辑，绑定唯一性/并发已在 `wechat-binding.service.spec.ts`/
// `wechat-poll-lease.service.spec.ts` 用真实 PG 覆盖。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { encryptBotToken } from "./bot-token-cipher";
import { MemberWechatBinding } from "./entities/member-wechat-binding.entity";
import type { WechatApiClient, WechatSendOutcome } from "./wechat-api.client";
import { WechatAdapter } from "./wechat.adapter";
import type { NormalizedImEvent } from "../im-channel-adapter.interface";

const TEST_KEY = Buffer.alloc(32, 3);

interface FakeBindingRepo {
  bindings: MemberWechatBinding[];
  findOne(opts: { where: Partial<MemberWechatBinding> }): Promise<MemberWechatBinding | null>;
}

function makeFakeBindingRepo(bindings: MemberWechatBinding[]): FakeBindingRepo {
  return {
    bindings,
    async findOne(opts) {
      const where = opts.where;
      return (
        bindings.find((row) =>
          (Object.keys(where) as (keyof MemberWechatBinding)[]).every((key) => row[key] === where[key]),
        ) ?? null
      );
    },
  };
}

function makeBinding(overrides: Partial<MemberWechatBinding> = {}): MemberWechatBinding {
  const row = new MemberWechatBinding();
  row.id = randomUUID();
  row.memberId = randomUUID();
  row.wechatUserId = "user@im.wechat";
  row.botTokenCiphertext = encryptBotToken("plain-bot-token", TEST_KEY, row.id);
  row.apiBaseUrl = null;
  row.status = "ACTIVE";
  row.getUpdatesCursor = "";
  row.pollingPausedUntil = null;
  row.pollerLeaseOwner = null;
  row.pollerLeaseExpiresAt = null;
  row.boundAt = new Date();
  row.revokedAt = null;
  row.createdAt = new Date();
  row.updatedAt = new Date();
  return Object.assign(row, overrides);
}

class FakeApiClient implements Pick<WechatApiClient, "sendMessage"> {
  lastCall: { toUserId: string; contextToken: string; text: string } | undefined;
  outcome: WechatSendOutcome = { kind: "accepted_no_error_signal" };
  async sendMessage(params: { toUserId: string; contextToken: string; text: string }): Promise<WechatSendOutcome> {
    this.lastCall = { toUserId: params.toUserId, contextToken: params.contextToken, text: params.text };
    return this.outcome;
  }
}

describe("WechatAdapter", () => {
  beforeAll(() => {
    process.env.WECHAT_TOKEN_ENCRYPTION_KEY = TEST_KEY.toString("base64");
    process.env.WECHAT_API_BASE_URL = "http://127.0.0.1:1/";
    process.env.NODE_ENV = "test";
  });

  function build(bindings: MemberWechatBinding[] = []) {
    const repo = makeFakeBindingRepo(bindings);
    const apiClient = new FakeApiClient();
    const adapter = new WechatAdapter(
      apiClient as unknown as WechatApiClient,
      repo as unknown as import("typeorm").Repository<MemberWechatBinding>,
    );
    return { adapter, repo, apiClient };
  }

  describe("sendMessage — ⚠️ 送达红线", () => {
    it("[核心] 无 target.imUserId → INVALID_TARGET，不发起协议调用", async () => {
      const { adapter, apiClient } = build();
      const result = await adapter.sendMessage({}, { text: "hi" });
      expect(result).toEqual({ success: false, errorCode: "INVALID_TARGET" });
      expect(apiClient.lastCall).toBeUndefined();
    });

    it("[核心] 无待消费 context_token（未收到过该用户的入站消息）→ NO_ACTIVE_CONTEXT_TOKEN，直接短路不发协议请求（硬约束2的应用层落地）", async () => {
      const { adapter, apiClient } = build();
      const result = await adapter.sendMessage({ imUserId: "user@im.wechat" }, { text: "hi" });
      expect(result).toEqual({ success: false, errorCode: "NO_ACTIVE_CONTEXT_TOKEN" });
      expect(apiClient.lastCall).toBeUndefined();
    });

    it("[核心] context_token 一次性消费：sendMessage 一次后，同一 imUserId 第二次调用又变回 NO_ACTIVE_CONTEXT_TOKEN", async () => {
      const binding = makeBinding({ wechatUserId: "user@im.wechat" });
      const { adapter } = build([binding]);
      adapter.noteInboundContextToken("user@im.wechat", "ctx-once");

      const first = await adapter.sendMessage({ imUserId: "user@im.wechat" }, { text: "第一条" });
      expect(first.success).toBe(true);

      const second = await adapter.sendMessage({ imUserId: "user@im.wechat" }, { text: "第二条" });
      expect(second).toEqual({ success: false, errorCode: "NO_ACTIVE_CONTEXT_TOKEN" });
    });

    it("[核心] 未绑定的 imUserId（有 context_token 但查无绑定行）→ NOT_BOUND", async () => {
      const { adapter } = build([]);
      adapter.noteInboundContextToken("ghost@im.wechat", "ctx-x");
      const result = await adapter.sendMessage({ imUserId: "ghost@im.wechat" }, { text: "hi" });
      expect(result).toEqual({ success: false, errorCode: "NOT_BOUND" });
    });

    it("[核心] ⚠️ 服务端 accepted_no_error_signal → success:true 但 errorCode 明确标注非送达确认（不得被误读为已送达）", async () => {
      const binding = makeBinding({ wechatUserId: "user@im.wechat" });
      const { adapter, apiClient } = build([binding]);
      apiClient.outcome = { kind: "accepted_no_error_signal" };
      adapter.noteInboundContextToken("user@im.wechat", "ctx-1");

      const result = await adapter.sendMessage({ imUserId: "user@im.wechat" }, { text: "hi" });
      expect(result.success).toBe(true);
      expect(result.errorCode).toBe("ACCEPTED_NO_DELIVERY_CONFIRMATION");
    });

    it("[核心] 服务端明确拒绝（如 -14）→ success:false，errorCode 携带错误码", async () => {
      const binding = makeBinding({ wechatUserId: "user@im.wechat" });
      const { adapter, apiClient } = build([binding]);
      apiClient.outcome = { kind: "server_rejected", errcode: -14, errmsg: "session timeout" };
      adapter.noteInboundContextToken("user@im.wechat", "ctx-1");

      const result = await adapter.sendMessage({ imUserId: "user@im.wechat" }, { text: "hi" });
      expect(result).toEqual({ success: false, errorCode: "-14" });
    });

    it("[边界] 网络错误/超时 → success:false, NETWORK_ERROR_OR_TIMEOUT", async () => {
      const binding = makeBinding({ wechatUserId: "user@im.wechat" });
      const { adapter, apiClient } = build([binding]);
      apiClient.outcome = { kind: "network_error_or_timeout" };
      adapter.noteInboundContextToken("user@im.wechat", "ctx-1");

      const result = await adapter.sendMessage({ imUserId: "user@im.wechat" }, { text: "hi" });
      expect(result).toEqual({ success: false, errorCode: "NETWORK_ERROR_OR_TIMEOUT" });
    });

    it("[正常] 只对生效中（ACTIVE）绑定发送，REVOKED 绑定视为未绑定（NOT_BOUND）", async () => {
      const binding = makeBinding({ wechatUserId: "user@im.wechat", status: "REVOKED" });
      const { adapter } = build([binding]);
      adapter.noteInboundContextToken("user@im.wechat", "ctx-1");
      const result = await adapter.sendMessage({ imUserId: "user@im.wechat" }, { text: "hi" });
      expect(result).toEqual({ success: false, errorCode: "NOT_BOUND" });
    });
  });

  describe("sendCard — 微信协议无富交互卡片，诚实返回不支持", () => {
    it("[核心] 恒返回 UNSUPPORTED_CHANNEL_CAPABILITY，不静默降级为文本", async () => {
      const { adapter } = build();
      const result = await adapter.sendCard({ imUserId: "user@im.wechat" }, { card: { foo: "bar" } });
      expect(result).toEqual({ success: false, errorCode: "UNSUPPORTED_CHANNEL_CAPABILITY" });
    });
  });

  describe("verifySignature — 无 webhook 入口的最小类型守卫", () => {
    it("[正常] 形如入站消息的对象（含 fromUserId）→ true", () => {
      const { adapter } = build();
      expect(adapter.verifySignature({ fromUserId: "u1" })).toBe(true);
    });

    it("[异常] 非法/不相关形状 → false", () => {
      const { adapter } = build();
      expect(adapter.verifySignature(null)).toBe(false);
      expect(adapter.verifySignature("not-an-object")).toBe(false);
      expect(adapter.verifySignature({ somethingElse: 1 })).toBe(false);
    });
  });

  describe("onEvent / dispatch", () => {
    it("[正常] 已注册的多个 handler 并发触发（同 feishu.adapter.ts dispatch() 先例）", async () => {
      const { adapter } = build();
      const received: NormalizedImEvent[] = [];
      const receivedB: NormalizedImEvent[] = [];
      adapter.onEvent(async (event) => {
        received.push(event);
      });
      adapter.onEvent(async (event) => {
        receivedB.push(event);
      });

      const event: NormalizedImEvent = {
        channel: "wechat_personal",
        eventType: "message_receive",
        eventId: "e1",
        occurredAt: new Date(),
        senderImUserId: "u1",
        text: "hi",
      };
      await adapter.dispatch(event);

      expect(received).toEqual([event]);
      expect(receivedB).toEqual([event]);
    });

    it("[正常] 无 handler 时 dispatch 是安全 no-op（W1 骨架阶段：不接 orchestrator）", async () => {
      const { adapter } = build();
      await expect(
        adapter.dispatch({
          channel: "wechat_personal",
          eventType: "message_receive",
          eventId: "e1",
          occurredAt: new Date(),
        }),
      ).resolves.toBeUndefined();
    });
  });
});
