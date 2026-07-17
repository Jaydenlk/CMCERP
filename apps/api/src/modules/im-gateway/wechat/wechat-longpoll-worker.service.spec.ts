// `WechatLongpollWorkerService` 编排测试 — 真实 Postgres（游标/租约持久化）+
// 假协议客户端（不真调微信 API）。覆盖任务书四条硬约束在编排层的落地：
//   1. 重启恢复：进程"重启"后从持久化 `getUpdatesCursor` 继续，不从 0 开始。
//   2. -14 处理：绝不清空/删除 `botTokenCiphertext`，只写冷却截止时间。
//   3. 单轮询者：租约被占用时不发起 `getUpdates`（真实 PG 租约，非假装）。
//   4. 群聊消息丢弃 + 消息去重（同一 messageId 只处理一次）。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource, Repository } from "typeorm";
import type { MessageDedupStore } from "../message-dedup.store";
import { encryptBotToken } from "./bot-token-cipher";
import { MemberWechatBinding } from "./entities/member-wechat-binding.entity";
import type {
  WechatApiClient,
  WechatGetUpdatesResult,
  WechatInboundMessage,
} from "./wechat-api.client";
import { WechatLongpollWorkerService } from "./wechat-longpoll-worker.service";
import { WechatPollLeaseService } from "./wechat-poll-lease.service";
import type { WechatAdapter } from "./wechat.adapter";
import {
  cleanupTestData,
  closeTestDataSource,
  createTestMember,
  getTestDataSource,
  TEST_MARKER,
} from "./test-support/real-db-fixtures";

const TEST_ENCRYPTION_KEY_BUF = Buffer.alloc(32, 9);

class FakeApiClient implements Pick<WechatApiClient, "getUpdates"> {
  calls: Array<{ botToken: string; cursor: string }> = [];
  private readonly queue: WechatGetUpdatesResult[] = [];

  enqueue(result: WechatGetUpdatesResult): void {
    this.queue.push(result);
  }

  async getUpdates(params: { baseUrl: URL; botToken: string; cursor: string }): Promise<WechatGetUpdatesResult> {
    this.calls.push({ botToken: params.botToken, cursor: params.cursor });
    const next = this.queue.shift();
    if (next) return next;
    // 队列耗尽后的稳态：同真实长轮询超时语义一致（`wechat-api.client.ts`
    // `getUpdates()` 超时分支）——原样回声传入的 cursor，不产生"假变化"，
    // 避免测试里的忙等窗口把断言目标游标覆盖成一个和被测事件无关的值。
    return { ok: true, messages: [], nextCursor: params.cursor };
  }
}

class FakeDedupStore implements MessageDedupStore {
  claimed = new Set<string>();
  async tryClaim(key: string): Promise<boolean> {
    if (this.claimed.has(key)) return false;
    this.claimed.add(key);
    return true;
  }
}

class FakeAdapter implements Pick<WechatAdapter, "dispatch" | "noteInboundContextToken"> {
  dispatched: unknown[] = [];
  noted: Array<{ wechatUserId: string; contextToken: string }> = [];
  async dispatch(event: unknown): Promise<void> {
    this.dispatched.push(event);
  }
  noteInboundContextToken(wechatUserId: string, contextToken: string): void {
    this.noted.push({ wechatUserId, contextToken });
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("WechatLongpollWorkerService（编排骨架，真实 PG 租约/游标）", () => {
  let dataSource: DataSource;
  let bindingRepo: Repository<MemberWechatBinding>;

  beforeAll(async () => {
    process.env.WECHAT_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY_BUF.toString("base64");
    process.env.WECHAT_API_BASE_URL = "http://127.0.0.1:1/";
    process.env.NODE_ENV = "test";
    dataSource = await getTestDataSource();
    bindingRepo = dataSource.getRepository(MemberWechatBinding);
  });

  afterEach(async () => {
    await cleanupTestData(dataSource);
  });

  afterAll(async () => {
    await closeTestDataSource();
  });

  async function createActiveBinding(overrides: Partial<MemberWechatBinding> = {}): Promise<string> {
    const member = await createTestMember(dataSource);
    const row = bindingRepo.create({
      memberId: member.id,
      wechatUserId: `${TEST_MARKER}-wechatuser-${randomUUID()}`,
      botTokenCiphertext: encryptBotToken("plaintext-bot-token", TEST_ENCRYPTION_KEY_BUF),
      apiBaseUrl: null,
      status: "ACTIVE",
      getUpdatesCursor: "",
      boundAt: new Date(),
      revokedAt: null,
      pollingPausedUntil: null,
      pollerLeaseOwner: null,
      pollerLeaseExpiresAt: null,
      ...overrides,
    });
    const saved = await bindingRepo.save(row);
    return saved.id;
  }

  function buildWorker(deps: { apiClient: FakeApiClient; dedup: FakeDedupStore; adapter: FakeAdapter }): WechatLongpollWorkerService {
    const leaseService = new WechatPollLeaseService(bindingRepo);
    return new WechatLongpollWorkerService(
      bindingRepo,
      leaseService,
      deps.apiClient as unknown as WechatApiClient,
      deps.dedup,
      deps.adapter as unknown as WechatAdapter,
    );
  }

  it("[核心] 重启恢复：从持久化 getUpdatesCursor 继续，不从空游标重新开始", async () => {
    const bindingId = await createActiveBinding({ getUpdatesCursor: "cursor-before-restart-42" });
    const apiClient = new FakeApiClient();
    const worker = buildWorker({ apiClient, dedup: new FakeDedupStore(), adapter: new FakeAdapter() });

    worker.startLoopFor(bindingId);
    await wait(150);
    await worker.stopLoopFor(bindingId);

    expect(apiClient.calls.length).toBeGreaterThan(0);
    expect(apiClient.calls[0].cursor).toBe("cursor-before-restart-42");
  });

  it("[正常] 收到消息：去重通过后推进游标+调用 adapter.dispatch()（不接 orchestrator，只落日志/转发）", async () => {
    const bindingId = await createActiveBinding();
    const apiClient = new FakeApiClient();
    const message: WechatInboundMessage = {
      fromUserId: "userA@im.wechat",
      contextToken: "ctx-1",
      text: "你好",
      messageId: "msg-1",
      createTimeMs: Date.now(),
    };
    apiClient.enqueue({ ok: true, messages: [message], nextCursor: "cursor-after-msg-1" });

    const dedup = new FakeDedupStore();
    const adapter = new FakeAdapter();
    const worker = buildWorker({ apiClient, dedup, adapter });

    worker.startLoopFor(bindingId);
    await wait(150);
    await worker.stopLoopFor(bindingId);

    const row = await bindingRepo.findOneByOrFail({ id: bindingId });
    expect(row.getUpdatesCursor).toBe("cursor-after-msg-1");
    expect(adapter.dispatched).toHaveLength(1);
    expect(adapter.dispatched[0]).toMatchObject({
      channel: "wechat_personal",
      eventType: "message_receive",
      senderImUserId: "userA@im.wechat",
      text: "你好",
    });
    expect(adapter.noted).toEqual([{ wechatUserId: "userA@im.wechat", contextToken: "ctx-1" }]);
  });

  it("[核心] 消息去重：同一 messageId 只 dispatch 一次（模拟长轮询偶发重复推送）", async () => {
    const bindingId = await createActiveBinding();
    const apiClient = new FakeApiClient();
    const message: WechatInboundMessage = { fromUserId: "userA@im.wechat", messageId: "dup-msg", text: "重复消息" };
    apiClient.enqueue({ ok: true, messages: [message], nextCursor: "c1" });
    apiClient.enqueue({ ok: true, messages: [message], nextCursor: "c1" }); // 服务端重复推送同一条

    const adapter = new FakeAdapter();
    const worker = buildWorker({ apiClient, dedup: new FakeDedupStore(), adapter });

    worker.startLoopFor(bindingId);
    await wait(150);
    await worker.stopLoopFor(bindingId);

    expect(adapter.dispatched).toHaveLength(1);
  });

  it("[边界] 群聊消息（group_id 存在）丢弃：不去重、不 dispatch（协议上 bot 进不了群）", async () => {
    const bindingId = await createActiveBinding();
    const apiClient = new FakeApiClient();
    apiClient.enqueue({
      ok: true,
      messages: [{ fromUserId: "userA@im.wechat", groupId: "group-1", text: "群消息", messageId: "g1" }],
      nextCursor: "c-group",
    });

    const adapter = new FakeAdapter();
    const worker = buildWorker({ apiClient, dedup: new FakeDedupStore(), adapter });

    worker.startLoopFor(bindingId);
    await wait(150);
    await worker.stopLoopFor(bindingId);

    expect(adapter.dispatched).toHaveLength(0);
  });

  it("[核心] -14 处理：绝不清空 bot_token，只写冷却截止时间（约1小时后，允许调度延迟误差）", async () => {
    const bindingId = await createActiveBinding();
    const apiClient = new FakeApiClient();
    apiClient.enqueue({ ok: false, errcode: -14, errmsg: "session timeout", messages: [] });
    // 冷却分支之后循环会 sleep 约1小时；用超长 idle 兜底，测试本身会在 stopLoopFor 后立即退出，不会真等 1 小时。
    apiClient.enqueue({ ok: true, messages: [], nextCursor: "unreached" });

    const before = await bindingRepo.findOneByOrFail({ id: bindingId });
    const originalCiphertext = before.botTokenCiphertext;

    const worker = buildWorker({ apiClient, dedup: new FakeDedupStore(), adapter: new FakeAdapter() });
    worker.startLoopFor(bindingId);
    await wait(150);
    await worker.stopLoopFor(bindingId);

    const after = await bindingRepo.findOneByOrFail({ id: bindingId });
    expect(after.botTokenCiphertext).toBe(originalCiphertext); // 硬约束：不清空/不换 token
    expect(after.pollingPausedUntil).not.toBeNull();
    const pausedMs = after.pollingPausedUntil!.getTime() - Date.now();
    // 允许调度/DB 往返误差，断言落在 [55分钟, 65分钟] 区间内，证明是约1小时冷却而非其它值。
    expect(pausedMs).toBeGreaterThan(55 * 60 * 1000);
    expect(pausedMs).toBeLessThan(65 * 60 * 1000);
    // 只发起了一次 getUpdates（-14 之后立即进入长时间 sleep，未在测试窗口内发起第二次）。
    expect(apiClient.calls).toHaveLength(1);
  });

  it("[核心/mutation 靶点] 单轮询者：租约已被其他 owner 持有时，本 worker 不发起 getUpdates", async () => {
    const bindingId = await createActiveBinding();
    // 模拟另一个进程已经持有租约（未过期）。
    const otherLease = new WechatPollLeaseService(bindingRepo);
    await otherLease.claim(bindingId, "other-process-owner");

    const apiClient = new FakeApiClient();
    const worker = buildWorker({ apiClient, dedup: new FakeDedupStore(), adapter: new FakeAdapter() });

    worker.startLoopFor(bindingId);
    await wait(150);
    await worker.stopLoopFor(bindingId);

    expect(apiClient.calls).toHaveLength(0); // 抢占失败，绝不发起轮询
    const row = await bindingRepo.findOneByOrFail({ id: bindingId });
    expect(row.pollerLeaseOwner).toBe("other-process-owner"); // 未被顶替
  });

  it("[正常] 绑定已 REVOKED（如轮询期间被撤销）→ 循环自然停止，不再调用 getUpdates", async () => {
    const bindingId = await createActiveBinding({ status: "REVOKED", revokedAt: new Date() });
    const apiClient = new FakeApiClient();
    const worker = buildWorker({ apiClient, dedup: new FakeDedupStore(), adapter: new FakeAdapter() });

    worker.startLoopFor(bindingId);
    await wait(100);

    expect(apiClient.calls).toHaveLength(0);
  });
});
