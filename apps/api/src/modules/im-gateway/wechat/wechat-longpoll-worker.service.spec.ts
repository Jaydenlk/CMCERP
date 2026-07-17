// `WechatLongpollWorkerService` 编排测试 — 真实 Postgres（游标/租约持久化）+
// 假协议客户端（不真调微信 API）。覆盖任务书四条硬约束在编排层的落地：
//   1. 重启恢复：进程"重启"后从持久化 `getUpdatesCursor` 继续，不从 0 开始。
//   2. -14 处理：绝不清空/删除 `botTokenCiphertext`，只写冷却截止时间。
//   3. 单轮询者：租约被占用时不发起 `getUpdates`（真实 PG 租约，非假装）。
//   4. 群聊消息丢弃 + 消息去重（同一 messageId 只处理一次）。
//
// 🔴 返修（AUDIT-W1-SOL.md B.2，sol 审计 FAIL 的真问题）：另外补了 4 条覆盖
// "轮询循环无自愈"修复的测试——mutation 靶点（自愈重试）、onModuleDestroy
// 释放租约、reconcile() 安全网、可观测性升级日志。见 `wechat-longpoll-
// worker.service.ts` 文件头"返修"注释与 `DELIVERY-W1.md` 返修节。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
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
    // bindingId 提前生成——加密时要传 AAD（= bindingId，见 `bot-token-
    // cipher.ts`"AAD 绑定记录标识"返修），提前生成后显式塞进 insert 行，
    // TypeORM 对已赋值的 `@PrimaryGeneratedColumn` 会原样落库。
    const bindingId = overrides.id ?? randomUUID();
    const row = bindingRepo.create({
      id: bindingId,
      memberId: member.id,
      wechatUserId: `${TEST_MARKER}-wechatuser-${randomUUID()}`,
      botTokenCiphertext: encryptBotToken("plaintext-bot-token", TEST_ENCRYPTION_KEY_BUF, bindingId),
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

  describe("返修：轮询自愈（AUDIT-W1-SOL.md B.2，sol 审计 FAIL 的真问题）", () => {
    it("[核心/mutation 靶点] 自愈：claim 首次失败（模拟旧实例未释放的、即将过期的租约）不再永久停止，退避重试后自动接管（sol P0 复现，已修）", async () => {
      const bindingId = await createActiveBinding();
      // 模拟"旧实例异常终止/优雅关闭未及时释放租约"：手工把租约设成一个
      // 已不存在的旧 owner 持有、很快过期（不用真的等生产 90s 窗口，缩短
      // 到 300ms 验证自愈逻辑本身，不是在测真实时长）。
      await bindingRepo.update(bindingId, {
        pollerLeaseOwner: "dead-old-instance",
        pollerLeaseExpiresAt: new Date(Date.now() + 300),
      });

      const apiClient = new FakeApiClient();
      const worker = buildWorker({ apiClient, dedup: new FakeDedupStore(), adapter: new FakeAdapter() });
      // 测试专用退避参数（生产默认 3~4s，测试没必要真等那么久——这两个字段
      // 是普通可写实例字段，不走 DI，见类字段注释）。
      worker.claimRetryBaseMs = 100;
      worker.claimRetryJitterMs = 50;

      worker.startLoopFor(bindingId);
      await wait(1500); // 远超租约过期窗口(300ms)+重试间隔(100~150ms)
      await worker.stopLoopFor(bindingId);

      // 掏空前（旧代码）：claim 首次失败后永久 return，apiClient.getUpdates
      // 恒为 0 次，租约永远停留在 dead-old-instance 名下。
      // 掏空后（本次修复）：租约过期后重试必然成功，至少发起过一次
      // getUpdates，且新实例已接管租约（owner 不再是旧实例）。
      expect(apiClient.calls.length).toBeGreaterThan(0);
      const row = await bindingRepo.findOneByOrFail({ id: bindingId });
      expect(row.pollerLeaseOwner).not.toBe("dead-old-instance");
    });

    it("[核心/mutation 靶点] onModuleDestroy 优雅关闭必须释放 DB 轮询租约（sol P0 复现根因之二：不释放会让新实例白等满 90s 租约窗口才能接手，叠加 claim 失败此前永久 return 的老 bug，后果就是'重启后永久静默'）", async () => {
      const bindingId = await createActiveBinding();
      const apiClient = new FakeApiClient();
      const worker = buildWorker({ apiClient, dedup: new FakeDedupStore(), adapter: new FakeAdapter() });

      worker.startLoopFor(bindingId);
      await wait(150); // 确认已经真的抢到了租约（不是还没跑到第一次 claim）

      let row = await bindingRepo.findOneByOrFail({ id: bindingId });
      expect(row.pollerLeaseOwner).not.toBeNull(); // 前提条件：租约确实被本实例持有

      await worker.onModuleDestroy(); // 模拟 SIGTERM/正常 redeploy 的优雅关闭路径（main.ts 已 enableShutdownHooks()）

      row = await bindingRepo.findOneByOrFail({ id: bindingId });
      // 掏空前（旧代码）：onModuleDestroy 只 abort 内存里的 controller，
      // 从不调用 leaseService.release()，这里仍会是本实例的 owner。
      expect(row.pollerLeaseOwner).toBeNull();
      expect(row.pollerLeaseExpiresAt).toBeNull();
    });

    it("[核心] reconcile()：发现 ACTIVE 绑定但本进程无活跃轮询循环时重新发起（周期性自愈扫描安全网，sol P0 建议）", async () => {
      const bindingId = await createActiveBinding();
      const apiClient = new FakeApiClient();
      const worker = buildWorker({ apiClient, dedup: new FakeDedupStore(), adapter: new FakeAdapter() });

      // 故意不调用 startLoopFor——模拟"这条绑定的循环因为某种原因（如
      // activeLoops 与 DB 状态短暂失步）在本进程里就是没有对应的轮询循环
      // 在跑"，reconcile() 应该主动发现并补上。
      await worker.reconcile();
      await wait(150);
      await worker.stopLoopFor(bindingId);

      expect(apiClient.calls.length).toBeGreaterThan(0); // reconcile 成功重新发起了轮询
    });

    it("[正常] 持续无法抢占租约（长期无人释放）时日志升级为 ERROR（可观测性：不能只在 WARN 里静默重试，sol'可观测'要求的落地）", async () => {
      const bindingId = await createActiveBinding();
      const otherLease = new WechatPollLeaseService(bindingRepo);
      await otherLease.claim(bindingId, "other-process-owner-long-lived"); // 90s 内不会过期

      const apiClient = new FakeApiClient();
      const worker = buildWorker({ apiClient, dedup: new FakeDedupStore(), adapter: new FakeAdapter() });
      worker.claimRetryBaseMs = 20;
      worker.claimRetryJitterMs = 5;

      const errorSpy = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      try {
        worker.startLoopFor(bindingId);
        await wait(300); // ~20~25ms 一次重试，至少 5 次失败才能跨过 LOUD_FAILURE_THRESHOLD
        await worker.stopLoopFor(bindingId);

        const loudCalls = errorSpy.mock.calls.filter((args) => String(args[0]).includes("可能需要人工介入排查"));
        expect(loudCalls.length).toBeGreaterThan(0);
      } finally {
        errorSpy.mockRestore();
      }
    });
  });

  describe("第二轮返修：3 个 P1 并发正确性缺口（AUDIT-W1-SOL-RE.md，gpt-5.6-sol + sonnet 对抗复审 FAIL(narrow)）", () => {
    it("[核心/mutation 靶点 P1-a] onModuleDestroy 释放租约超时保护：release() 永不返回时优雅关闭仍必须在超时后正常返回，不挂住进程（同 G65'shutdown 无超时 await'同类坑位）", async () => {
      const bindingId = await createActiveBinding();
      class HangingLeaseService implements Pick<WechatPollLeaseService, "claim" | "release"> {
        async claim(): Promise<boolean> {
          return true;
        }
        release(): Promise<void> {
          // 永不 resolve/reject —— 模拟关闭瞬间 DB 网络分区，UPDATE 语句既
          // 不成功也不失败，只是无限期挂起。
          return new Promise(() => {});
        }
      }
      const apiClient = new FakeApiClient();
      const worker = new WechatLongpollWorkerService(
        bindingRepo,
        new HangingLeaseService() as unknown as WechatPollLeaseService,
        apiClient as unknown as WechatApiClient,
        new FakeDedupStore(),
        new FakeAdapter() as unknown as WechatAdapter,
      );
      worker.releaseTimeoutMs = 50; // 测试专用：跳过生产 5s 真实等待

      worker.startLoopFor(bindingId);
      await wait(80); // 确认循环已真正跑起来（activeLoops 里有条目待 release）

      const watchdogSentinel = Symbol("watchdog-timeout");
      const watchdog = wait(1000).then(() => watchdogSentinel);
      const result = await Promise.race([
        worker.onModuleDestroy().then(() => "destroyed" as const),
        watchdog,
      ]);

      // 掏空前（旧代码：裸 `await release().catch(...)`，无超时）：release()
      // 永不 resolve，`.catch()` 拦不住永久 pending，`Promise.all` 永不完成，
      // `onModuleDestroy()` 永不返回 —— `Promise.race` 只能等到 1000ms 的
      // watchdog 胜出，下面这条断言会变红（result === watchdogSentinel）。
      // 修复后：`releaseTimeoutMs`(50ms) 到点后 `releaseLeaseWithTimeout()`
      // 主动放弃等待，`onModuleDestroy()` 正常返回，远早于 watchdog。
      expect(result).toBe("destroyed");
    });

    it("[核心/mutation 靶点 P1-b] consecutiveFailures 只在整轮迭代真正成功后才清零：claim 持续成功、下游（decrypt/API）持续抛错时计数必须累积到 ERROR 阈值", async () => {
      const bindingId = await createActiveBinding();
      class ThrowingApiClient implements Pick<WechatApiClient, "getUpdates"> {
        async getUpdates(): Promise<WechatGetUpdatesResult> {
          // 模拟真实下游故障（解密失败/微信 API 报错等）——不是"claim 失败"，
          // claim 本身在本用例里每轮都会真实成功（同 owner 可重入，见
          // AUDIT-W1-SOL-RE.md Q3），只有 getUpdates() 之后的环节持续故障。
          throw new Error("模拟下游持续故障（如 decrypt 失败/微信 API 报错）");
        }
      }
      const apiClient = new ThrowingApiClient();
      const leaseService = new WechatPollLeaseService(bindingRepo);
      const worker = new WechatLongpollWorkerService(
        bindingRepo,
        leaseService,
        apiClient as unknown as WechatApiClient,
        new FakeDedupStore(),
        new FakeAdapter() as unknown as WechatAdapter,
      );
      worker.claimRetryBaseMs = 20;
      worker.claimRetryJitterMs = 5;

      const errorSpy = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      try {
        worker.startLoopFor(bindingId);
        await wait(300); // ~20~25ms 一次重试，至少 5 次下游失败才能跨过 LOUD_FAILURE_THRESHOLD
        await worker.stopLoopFor(bindingId);

        // 掏空前（旧代码：claim 成功后无条件清零）：每轮都是"claim 成功
        // 清零→下游抛错 +1"，consecutiveFailures 永远在 0/1 之间摆动，
        // 永远到不了阈值 5，这里 loudCalls 恒为 0（红）。
        // 修复后：claim 成功不再直接清零，下游持续抛错的计数能正确累积，
        // 触发 ERROR 告警。
        const loudCalls = errorSpy.mock.calls.filter((args) => String(args[0]).includes("可能需要人工介入排查"));
        expect(loudCalls.length).toBeGreaterThan(0);
      } finally {
        errorSpy.mockRestore();
      }
    });

    it("[核心/mutation 靶点 P1-c] onModuleDestroy 与在途 reconcile() 竞态：shutdown 后不会用'过期'的 ACTIVE 列表复活新轮询循环", async () => {
      const bindingId = await createActiveBinding();
      const apiClient = new FakeApiClient();
      const worker = buildWorker({ apiClient, dedup: new FakeDedupStore(), adapter: new FakeAdapter() });

      // 人为卡住 reconcile() 内部的 find()，模拟"定时器恰好在 SIGTERM 到达
      // 前一刻已经触发、find() 已发出但尚未返回"这一自然时序
      // （AUDIT-W1-SOL-RE.md Q5/c 完整时序推演）。
      let releaseFind: (() => void) | undefined;
      const realFind = bindingRepo.find.bind(bindingRepo);
      const findSpy = jest.spyOn(bindingRepo, "find").mockImplementationOnce(async (...args) => {
        const rows = await realFind(...args);
        await new Promise<void>((resolve) => {
          releaseFind = resolve;
        });
        return rows;
      });

      try {
        const reconcilePromise = worker.reconcile(); // 卡在 find() 里，尚未走到 for 循环
        await wait(30); // 确认 find() 已经发出且卡住
        await worker.onModuleDestroy(); // shutdown 先跑完：shuttingDown=true + activeLoops 清空（此时本就是空的）

        releaseFind?.(); // 放行 find()，reconcile() 的 for 循环这才真正执行（如果没有 shuttingDown 守卫）
        await reconcilePromise;
        await wait(150); // 给"如果复活了"的循环留出发起 getUpdates 的时间

        // 掏空前（旧代码：reconcile() 无 shuttingDown 检查）：find() 放行后
        // 会看到 bindingId 仍是 ACTIVE 且 activeLoops 里没有它（已被
        // onModuleDestroy 清空），于是 startLoopFor() 复活一条未被任何 abort
        // 信号关联的新循环，apiClient.calls.length 会 > 0（红）。
        // 修复后：reconcile() 在 find() 返回后检查到 shuttingDown=true，
        // 直接放弃，不再复活循环。
        expect(apiClient.calls.length).toBe(0);
      } finally {
        findSpy.mockRestore();
        // 安全网：mutation 验证（临时移除 shuttingDown 守卫）时 reconcile()
        // 会真的复活一条无人管的 runLoop() 零延迟热循环——不清理它会在
        // afterEach cleanupTestData() 期间和它抢真实 DB 连接，甚至让整个
        // jest 进程因事件循环不空而无法退出。无论断言是否通过都主动收尾，
        // 不依赖 stopLoopFor() 本身是否完全免疫这条竞态（这正是 f 项登记
        // 的遗留债务，见 DELIVERY 里的架构债处置）。
        await worker.stopLoopFor(bindingId).catch(() => undefined);
      }
    });
  });
});
