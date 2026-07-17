// 长轮询编排骨架 — "每个绑定一条永不停的 getUpdates 循环"（任务书原文）。
//
// 关键约束（leader 实测，任务书原文）："每个 bot_token 只能有一个轮询者……
// 两个进程抢同一 token 会随机分走消息"——本文件每轮迭代都先经
// `WechatPollLeaseService` 原子抢占/续租，抢占失败立即放弃本次循环（见
// `wechat-poll-lease.service.ts` 头部注释）。
//
// N 条 35s 长连接常驻的资源问题：本实现是**纯异步**（`async/await` + Node
// 单线程事件循环），不是 thread-per-connection——每条"循环"只是一个未被
// await 阻塞其它循环的 Promise 链，N 条并发 `fetch()` 调用共享同一事件循环，
// 不额外占用 OS 线程/内存栈（波P③容器资源预算：这类常驻 IO 与 PG
// pool/BullMQ concurrency 是不同资源维度，占用的是 fetch 并发连接数与
// 少量闭包内存，量级见 `DELIVERY-W1.md`"资源预算"一节）。
//
// -14 处理红线（任务书原文）："照官方=冷却后用同一 token 重试，别删 token
// 逼用户重扫"——`decidePollOutcome()`（`wechat-longpoll-policy.ts`）的
// `stale_token` 分支只产出"下次可以重试的时间点"，本文件绝不在该分支清空/
// 删除 `botTokenCiphertext`，也绝不触发重新扫码流程。
//
// ⚠️ 本卡边界（任务书"只建骨架，不做对话"）：收到消息后**只落库/记日志**——
// 落库 = 持久化 `getUpdatesCursor`（证明消息没有被静默吞掉，进程重启不丢不
// 重复消费，见测试）；记日志 = 结构化 `Logger.log`。**不接 GLM、不回复**
// （`WechatAdapter.dispatch()` 在本卡阶段 `handlers` 数组为空，是安全 no-op，
// 接入 orchestrator 是 W2/W3 的范围）。本卡也**不新建消息归档表**——docs/26
// 原设计里没有为此单独建表的先例，KISS：一张新表要服务未来某个尚未存在的
// 消费方，属于"以后也许会用"的预建，不在本卡新增。
//
// 🔴 **返修（AUDIT-W1-SOL.md B.2，gpt-5.6-sol 审计 FAIL 的真问题，已用真实
// PG 集成测试复现并修复）**：轮询循环此前存在"重启后可能永久静默停止"的
// 缺陷——① `claim()` 失败或循环内任意未捕获异常后**永久 `return`，无重试**；
// ② `onModuleDestroy()`（正常优雅关闭/redeploy 路径，`main.ts` 已
// `enableShutdownHooks()`，SIGTERM 会真的触发这个钩子）**不释放 DB 租约**。
// 两者叠加：几乎任何一次正常的进程重启/redeploy 都可能让部分绑定的轮询
// 永久静默停止，需要人工重新扫码才能恢复，且没有任何监控信号提示。
// 本次修复（按 sol 给的方向落地）：
//   1. `runLoop()` 把"抢占租约"到"处理一次 getUpdates 结果"整个迭代体包进
//      统一 try/catch——claim 失败与任意未捕获异常都不再 `return`，而是
//      退避重试（固定区间+随机抖动，见 `claimRetryBaseMs`/`claimRetryJitterMs`
//      字段注释），回到循环顶部重新读取最新状态+重新抢占租约。循环现在
//      只有两个合法退出口：绑定不再 ACTIVE（业务终态）、外部主动 abort
//      （`stopLoopFor`/`onModuleDestroy`）。
//   2. `onModuleDestroy()` 优雅关闭时对本进程持有的每条绑定调用
//      `leaseService.release()`，新实例可以立即接管，不用等满 90 秒租约
//      窗口。
//   3. 新增 `reconcile()` 周期性扫描（`reconcileIntervalMs`，默认 20s）：
//      找出"DB 记录 ACTIVE 但本进程没有对应轮询循环"的绑定并重新发起——
//      兜底 claim 重试机制覆盖不到的边缘情况（如未预见的 bug 导致循环整体
//      退出），是 sol 建议的"轻量周期性 reconciliation"安全网。
//   4. 可观测性：连续失败达到 `LOUD_FAILURE_THRESHOLD` 次后日志从 WARN
//      升级到 ERROR（"可能需要人工介入排查"），不再有"轮询早就挂了但只在
//      WARN 日志里悄悄重试、没人会注意到"的静默状态。
//
// 🔴 **第二轮返修（AUDIT-W1-SOL-RE.md，gpt-5.6-sol + sonnet 对抗复审 FAIL
// (narrow) 判定的 3 个新 P1，均已用 mutation 证据验证）**：上面这轮返修本身
// 关闭了原 P0，但暴露/引入了 3 个并发正确性缺口：
//   a. `onModuleDestroy()` 的 `leaseService.release()` 无超时保护——全仓
//      无 `statement_timeout` 等 PG 语句级超时配置，DB 网络分区时这次
//      UPDATE 的 Promise 永久 pending，`.catch()` 拦不住，会让优雅关闭永久
//      挂住（同 G65"shutdown 无超时 await"同类坑位）。修：`releaseLease
//      WithTimeout()` 给每次 release() 套 `Promise.race` 超时（默认 5s，
//      `releaseTimeoutMs` 可写字段，测试可覆写），超时记 WARN 放行关闭，
//      不阻塞进程退出——反正即便没释放成功，90s TTL 本身就是兜底。
//   b. `consecutiveFailures` 此前在 claim 成功后无条件清零——"同 owner 可
//      重入"意味着只要不是被别的 owner 长期占用租约，claim 几乎总能成功，
//      于是"claim 成功→下游（解密/API/dedup）抛错"这类真实故障会让计数
//      永远在 0/1 之间摆动，永远到不了 `LOUD_FAILURE_THRESHOLD`，ERROR
//      告警对多数真实故障模式完全失效。修：只在整轮迭代真正走到
//      `decision.kind === "ok"` 分支末尾（claim+解密+API 调用+消息处理+
//      游标推进全部无异常）才清零；`transient_error` 分支补上计数递增。
//   c. `onModuleDestroy()` 同步 `activeLoops.clear()` 与在途 `reconcile()`
//      存在竞态——`reconcile()` 的 `find()` 可能恰好卡在 SIGTERM 到达前一刻
//      尚未返回，`clearInterval` 只能挡住*未来*的定时器触发，挡不住这次
//      *已经在途*的调用；`find()` 返回后拿着"过期"的 ACTIVE 列表对每一条都
//      判定"本进程无活跃循环"（因为 map 已被清空）从而复活未被任何 abort
//      信号关联的新循环。修：新增 `shuttingDown` 标志，`onModuleDestroy()`
//      最先置位，`reconcile()` 在 `find()` 前后都检查，为真则直接放弃不再
//      `startLoopFor()`。
// 详见 `wt\w1\DELIVERY-W1-P1FIX.md`（mutation 红/绿证据、P2 nit 处置）。
import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { Inject } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { resolveWechatIntegrationConfig } from "../../../config/external-integrations";
import {
  DEFAULT_MESSAGE_DEDUP_TTL_SECONDS,
  MESSAGE_DEDUP_STORE,
  type MessageDedupStore,
} from "../message-dedup.store";
import { decodeWechatTokenEncryptionKey, decryptBotToken } from "./bot-token-cipher";
import { MemberWechatBinding } from "./entities/member-wechat-binding.entity";
import type { WechatInboundMessage } from "./wechat-api.client";
import { WechatApiClient } from "./wechat-api.client";
import { decidePollOutcome, WECHAT_TRANSIENT_ERROR_BACKOFF_MS } from "./wechat-longpoll-policy";
import { WechatPollLeaseService } from "./wechat-poll-lease.service";
import { WechatAdapter } from "./wechat.adapter";

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    // 🔴 P2 nit 顺手修（AUDIT-W1-SOL-RE.md ⑤d）：正常到点完成的路径此前不
    // 移除 abort listener——同一条 runLoop() 的 `signal` 在整个循环生命周期
    // 内是同一个对象，长期失败/长期冷却的单条绑定每次 sleep() 都会新增一个
    // 监听器且从不回收（`AbortSignal` 走 WHATWG `EventTarget`，不会触发
    // `MaxListenersExceededWarning`，更隐蔽）。两条完成路径（正常到点 /
    // 被 abort）都显式清理，保证监听器数量不随失败次数增长。
    let timer: ReturnType<typeof setTimeout>;
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

@Injectable()
export class WechatLongpollWorkerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(WechatLongpollWorkerService.name);
  /** 本进程实例标识，用作轮询租约的 owner 值（`WechatPollLeaseService`）。 */
  private readonly instanceId = `${process.pid}-${randomUUID()}`;
  private readonly activeLoops = new Map<string, AbortController>();
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;

  /** 🔴 返修 P1-c（AUDIT-W1-SOL-RE.md Q5/⑤c）：`onModuleDestroy()` 最先置
   * 位为 `true`；`reconcile()` 在 `find()` 前后都检查这个标志，为真就直接
   * 放弃、不再 `startLoopFor()`——防止在途 reconcile() 在关闭过程中拿着
   * "过期"的 ACTIVE 列表复活未被任何 abort 信号关联的新循环。 */
  private shuttingDown = false;

  /** claim() 失败/循环内未捕获异常后的重试等待基准（毫秒）——不是走 DI 的
   * 构造参数，是普通可写实例字段：生产环境用默认值，测试可以构造后直接
   * 覆写这两个字段跳过真实等待（见 `wechat-longpoll-worker.service.spec.ts`
   * "自愈"用例），不需要为此新增 DI token 增加装配复杂度。固定区间+随机
   * 抖动而非指数退避——sol："指数退避或固定间隔都可以，别惊群"，本卡规模
   * （几十条绑定）固定区间+抖动已经足够简单且有效防止多个绑定同时到期时
   * 的抢 claim 惊群续爬。 */
  claimRetryBaseMs = 3_000;
  claimRetryJitterMs = 1_000;

  /** 周期性 reconciliation 扫描间隔（毫秒）——sol P0 建议"轻量周期性
   * reconciliation"的落地，兜底 claim 重试机制覆盖不到的边缘情况。同上，
   * 测试可直接覆写。 */
  reconcileIntervalMs = 20_000;

  /** 🔴 返修 P1-a（AUDIT-W1-SOL-RE.md Q6/⑤a）：`onModuleDestroy()` 优雅关闭
   * 时给每次 `leaseService.release()` 套的超时上限（毫秒）——DB 网络分区/
   * 无响应时放弃等待，记 WARN 后让关闭流程继续，不阻塞进程退出（90s TTL
   * 本身就是兜底）。同上，不走 DI，测试可直接覆写跳过真实等待。 */
  releaseTimeoutMs = 5_000;

  /** 连续失败达到这个次数后，日志从 WARN 升级为 ERROR（"可能需要人工介入
   * 排查"）——sol"可观测性"要求的落地：偶发失败静默重试即可，持续失败必须
   * 有一个人能看见的信号。 */
  private static readonly LOUD_FAILURE_THRESHOLD = 5;

  constructor(
    @InjectRepository(MemberWechatBinding)
    private readonly bindingRepo: Repository<MemberWechatBinding>,
    private readonly leaseService: WechatPollLeaseService,
    private readonly apiClient: WechatApiClient,
    @Inject(MESSAGE_DEDUP_STORE) private readonly dedupStore: MessageDedupStore,
    private readonly adapter: WechatAdapter,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // 同 `feishu-event-subscriber.ts onModuleInit()` 先例：env 未配置时跳过
    // 真实外部 I/O 启动，模块其余逻辑（协议/编排单测）仍可独立验证。额外
    // 用 NODE_ENV=test 兜底门禁，防止门禁/真 boot 测试环境里若共享开发库
    // 恰好残留 ACTIVE 绑定行，误触发对 `ilinkai.weixin.qq.com` 的真实调用
    // （质量红线"不真调微信 API 跑测试"）。
    if (process.env.NODE_ENV === "test") {
      this.logger.log(
        "[wechat-longpoll] NODE_ENV=test，跳过真实长轮询启动（协议/编排逻辑仍可独立单测）",
      );
      return;
    }
    if (!process.env.WECHAT_TOKEN_ENCRYPTION_KEY) {
      this.logger.warn(
        "[wechat-longpoll] WECHAT_TOKEN_ENCRYPTION_KEY 未配置，跳过真实长轮询启动",
      );
      return;
    }
    const bindings = await this.bindingRepo.find({ where: { status: "ACTIVE" } });
    this.logger.log(`[wechat-longpoll] 启动时发现 ${bindings.length} 条生效绑定，逐一发起长轮询`);
    for (const binding of bindings) {
      this.startLoopFor(binding.id);
    }
    this.startReconciliationTimer();
  }

  async onModuleDestroy(): Promise<void> {
    // 🔴 返修 P1-c（AUDIT-W1-SOL-RE.md Q5/⑤c）：必须最先置位——在途的
    // reconcile() 可能正卡在 `await this.bindingRepo.find(...)`，稍后才会
    // 检查这个标志；先置位保证它一旦检查就能看到"正在关闭"，不会用查到的
    // （此时已经"过期"的）ACTIVE 列表去 startLoopFor() 复活新循环。
    this.shuttingDown = true;
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
    const bindingIds = [...this.activeLoops.keys()];
    for (const controller of this.activeLoops.values()) {
      controller.abort();
    }
    this.activeLoops.clear();
    // 🔴 sol P0 修复核心之二：优雅关闭（SIGTERM/正常 redeploy，`main.ts` 已
    // `enableShutdownHooks()`）必须释放 DB 租约，否则新实例要等满 90s 租约
    // 窗口才能接手——叠加"claim 失败此前永久 return"的老 bug，后果就是
    // "任何一次正常重启都可能让部分绑定永久静默停止"（AUDIT-W1-SOL.md B.2
    // 第2条，已用真实 PG 测试复现，见 spec 文件）。`release()` 只清空自己
    // 持有的租约（`WHERE pollerLeaseOwner = 自己`），不会误清别的 owner
    // 刚抢到的新租约。
    // 🔴 返修 P1-a：每次 release() 都套超时（见 `releaseLeaseWithTimeout()`
    // 注释），DB 故障时不会永久挂住这个 `Promise.all`。
    await Promise.all(bindingIds.map((bindingId) => this.releaseLeaseWithTimeout(bindingId)));
  }

  /** 🔴 返修 P1-a（AUDIT-W1-SOL-RE.md Q6/⑤a，同 G65"shutdown 无超时 await"
   * 同类坑位）：`release()`（`wechat-poll-lease.service.ts`）只是一次裸的
   * TypeORM `.execute()`——全仓 grep `statement_timeout`/`query_timeout`/
   * `idle_in_transaction_session_timeout` 零命中，`pg-pool.ts` 唯一相关的
   * `connectionTimeoutMillis` 只约束"从连接池取空闲连接"这一步，对"连接已
   * 建立、正在等待一条已发出 SQL 的响应"这种网络分区场景完全不生效。DB
   * 故障时这次 UPDATE 的 Promise 既不 resolve 也不 reject，`.catch()` 拦不
   * 住永久 pending，会让 `onModuleDestroy()`/Nest shutdown hook 永久挂住。
   * 给每次调用套 `Promise.race` 超时：超过 `releaseTimeoutMs`（默认 5s）
   * 就放弃等待，记 WARN 后让关闭流程正常返回——即便这次没释放成功，Q1 已
   * 修复的自愈重试机制本身能在 90s TTL 过期后自动接管，不会退化到"永久
   * 静默"，只是退化到返修前"最多等 90 秒"的行为，可接受。 */
  private async releaseLeaseWithTimeout(bindingId: string): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = Symbol("release-timeout");
    const timeoutPromise = new Promise<typeof timedOut>((resolve) => {
      timer = setTimeout(() => resolve(timedOut), this.releaseTimeoutMs);
      timer.unref();
    });
    try {
      const outcome = await Promise.race([
        this.leaseService.release(bindingId, this.instanceId).then(() => "released" as const),
        timeoutPromise,
      ]);
      if (outcome === timedOut) {
        this.logger.warn(
          `[wechat-longpoll] 优雅关闭释放绑定 ${bindingId} 轮询租约超时(${this.releaseTimeoutMs}ms)，放弃等待继续关闭流程，依赖 90s TTL 自然过期兜底（不会退化到永久静默）`,
        );
      }
    } catch (error) {
      this.logger.error(
        `[wechat-longpoll] 优雅关闭释放绑定 ${bindingId} 轮询租约失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private startReconciliationTimer(): void {
    this.reconcileTimer = setInterval(() => {
      this.reconcile().catch((error) => {
        this.logger.error(
          `[wechat-longpoll] 周期性 reconciliation 扫描失败: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, this.reconcileIntervalMs);
    // 这个 timer 本身不该是"进程还活着"的理由，不阻塞优雅退出。
    this.reconcileTimer.unref();
  }

  /** 周期性自愈扫描（sol P0 建议的"轻量周期性 reconciliation"）：找出
   * "DB 记录 ACTIVE 但本进程当前没有对应轮询循环"的绑定并重新发起。
   * `startLoopFor()` 本身对已在跑的 bindingId 是幂等 no-op，这里对全部
   * ACTIVE 绑定无脑调用一次即可，不需要额外去重逻辑（KISS）。公开方法，
   * 供测试直接调用验证，不必等真实定时器触发。 */
  async reconcile(): Promise<void> {
    if (this.shuttingDown) {
      return;
    }
    const bindings = await this.bindingRepo.find({ where: { status: "ACTIVE" } });
    if (this.shuttingDown) {
      // 🔴 返修 P1-c（AUDIT-W1-SOL-RE.md Q5/⑤c）：关键窗口——
      // `onModuleDestroy()` 可能就是在这次 `find()` 等待期间才把
      // `shuttingDown` 置位并同步清空 `activeLoops`，此时手上这份查询结果
      // 已经"过期"（即便里面每一条在 DB 里依然真实 ACTIVE），绝不能再据此
      // `startLoopFor()` 复活未被任何 abort 信号关联的新循环。
      return;
    }
    for (const binding of bindings) {
      if (!this.activeLoops.has(binding.id)) {
        this.logger.warn(
          `[wechat-longpoll] reconciliation 发现绑定 ${binding.id} 本进程无活跃轮询循环，重新发起`,
        );
        this.startLoopFor(binding.id);
      }
    }
  }

  /** 幂等：同一 `bindingId` 已有本进程内循环时直接返回（进程内防重复发起，
   * 跨进程的"单轮询者"由 `WechatPollLeaseService` 的 DB 原子租约兜底）。 */
  startLoopFor(bindingId: string): void {
    if (this.activeLoops.has(bindingId)) {
      return;
    }
    const controller = new AbortController();
    this.activeLoops.set(bindingId, controller);
    this.runLoop(bindingId, controller.signal)
      .catch((error) => {
        // 理论上不应该走到这里——`runLoop()` 内部已经把"claim 失败/任意
        // 异常"统一收口成退避重试，不再对外抛错。真走到这里说明重试逻辑
        // 自身出了意料之外的 bug；不在这里再做一次重试（避免重试逻辑本身
        // 出错时死循环），而是记录 ERROR 留痕，交给周期性 `reconcile()`
        // 在下一个扫描周期重新发起（安全网兜底，不是"永久静默"）。
        this.logger.error(
          `[wechat-longpoll] 轮询循环异常退出 bindingId=${bindingId}，等待下一轮 reconciliation 重新接管: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        this.activeLoops.delete(bindingId);
      });
  }

  async stopLoopFor(bindingId: string): Promise<void> {
    const controller = this.activeLoops.get(bindingId);
    controller?.abort();
    this.activeLoops.delete(bindingId);
    await this.leaseService.release(bindingId, this.instanceId);
  }

  private async runLoop(bindingId: string, signal: AbortSignal): Promise<void> {
    let consecutiveFailures = 0;
    while (!signal.aborted) {
      try {
        const binding = await this.bindingRepo.findOne({ where: { id: bindingId } });
        if (!binding || binding.status !== "ACTIVE") {
          this.logger.log(`[wechat-longpoll] 绑定 ${bindingId} 已非 ACTIVE，停止轮询`);
          return;
        }

        const claimed = await this.leaseService.claim(bindingId, this.instanceId);
        if (!claimed) {
          consecutiveFailures += 1;
          await this.retryAfterFailure(
            bindingId,
            "轮询租约被其他实例持有或尚未过期",
            consecutiveFailures,
            signal,
          );
          // 🔴 sol P0 修复核心之一：不再 return——回到循环顶部重新读取最新
          // 状态 + 重新抢占租约。租约自然过期（旧实例崩溃/优雅关闭未及时
          // 释放）后下一次重试会自动成功，无需人工介入重新扫码。
          continue;
        }
        // 🔴 返修 P1-b（AUDIT-W1-SOL-RE.md Q7-2/⑤b）：此前这里紧跟着一行
        // `consecutiveFailures = 0`——但"同 owner 可重入"（Q3）意味着只要
        // 不是被别的 owner 长期占用，claim 几乎总能成功，claim 成功本身
        // 不能证明"这一轮真的健康"。真正的下游故障（配置错误/解密失败/
        // API 报错，见下方 catch）会变成"claim 成功清零→下游抛错+1"每轮
        // 摆动在 0/1 之间，永远到不了 `LOUD_FAILURE_THRESHOLD`，ERROR
        // 告警对多数真实故障模式完全失效。改为只在整轮迭代真正走到下方
        // `decision.kind === "ok"` 分支末尾（claim+解密+API 调用+消息处理
        // +游标推进全部无异常）才清零，claim 成功本身不再直接清零。

        if (binding.pollingPausedUntil && binding.pollingPausedUntil.getTime() > Date.now()) {
          await sleep(binding.pollingPausedUntil.getTime() - Date.now(), signal);
          continue; // 醒来后回到循环顶部重新读取最新状态+重新抢占租约
        }

        const config = resolveWechatIntegrationConfig();
        const key = decodeWechatTokenEncryptionKey(config.tokenEncryptionKeyBase64);
        const botToken = decryptBotToken(binding.botTokenCiphertext, key, binding.id);
        const apiBaseUrl = binding.apiBaseUrl ? new URL(binding.apiBaseUrl) : config.apiBaseUrl;

        const result = await this.apiClient.getUpdates({
          baseUrl: apiBaseUrl,
          botToken,
          cursor: binding.getUpdatesCursor,
        });
        const decision = decidePollOutcome(result);

        if (decision.kind === "stale_token") {
          await this.bindingRepo.update(bindingId, { pollingPausedUntil: decision.pausedUntil });
          continue;
        }
        if (decision.kind === "transient_error") {
          // 🔴 返修 P1-b（AUDIT-W1-SOL-RE.md Q7-3）：此前这个分支完全不计
          // 失败次数——微信 API 持续返回非 -14 错误时会永远静默重试，同样
          // 到不了 ERROR 告警。
          consecutiveFailures += 1;
          await sleep(WECHAT_TRANSIENT_ERROR_BACKOFF_MS, signal);
          continue;
        }

        // decision.kind === "ok"
        for (const message of result.messages) {
          await this.handleInboundMessage(binding.memberId, message);
        }
        if (result.nextCursor !== undefined && result.nextCursor !== binding.getUpdatesCursor) {
          await this.bindingRepo.update(bindingId, { getUpdatesCursor: result.nextCursor });
        }
        // 🔴 返修 P1-b：只有走到这里——claim 成功+解密成功+API 调用成功+
        // 消息处理与游标推进都没抛异常——才算"整轮迭代真正成功完成"，此时
        // 清零才有意义（真正证明这一轮从头到尾都健康，而不仅仅是抢到了
        // 租约）。
        consecutiveFailures = 0;
        // 官方保活姿势=零延迟立即发下一次（不 sleep），见文件头注释。
      } catch (error) {
        // 🔴 sol P0 修复核心之一（续）："claim 失败"之外的任意未捕获异常
        // （配置/解密失败、getUpdates 抛错、DB/Redis 瞬时故障等）此前同样
        // 永久 return，本次统一收口到同一条退避重试路径——循环现在只剩两个
        // 合法退出口：绑定不再 ACTIVE（上方业务终态 return）、外部主动
        // abort（while 条件）。不再有"静默永久停止且无人知道"的第三个出口。
        consecutiveFailures += 1;
        await this.retryAfterFailure(
          bindingId,
          `未捕获异常: ${error instanceof Error ? error.message : String(error)}`,
          consecutiveFailures,
          signal,
        );
      }
    }
  }

  private async retryAfterFailure(
    bindingId: string,
    reason: string,
    consecutiveFailures: number,
    signal: AbortSignal,
  ): Promise<void> {
    this.reportRetryableFailure(bindingId, reason, consecutiveFailures);
    await sleep(this.computeClaimRetryDelayMs(), signal);
  }

  private computeClaimRetryDelayMs(): number {
    return this.claimRetryBaseMs + Math.floor(Math.random() * Math.max(this.claimRetryJitterMs, 1));
  }

  private reportRetryableFailure(bindingId: string, reason: string, consecutiveFailures: number): void {
    if (consecutiveFailures >= WechatLongpollWorkerService.LOUD_FAILURE_THRESHOLD) {
      this.logger.error(
        `[wechat-longpoll] 绑定 ${bindingId} 轮询已连续失败 ${consecutiveFailures} 次（最近一次: ${reason}），已自动退避重试但长期未恢复，可能需要人工介入排查`,
      );
      return;
    }
    this.logger.warn(
      `[wechat-longpoll] 绑定 ${bindingId} 轮询本轮失败（第 ${consecutiveFailures} 次，${reason}），退避后自动重试`,
    );
  }

  private async handleInboundMessage(memberId: string, message: WechatInboundMessage): Promise<void> {
    if (message.groupId) {
      // W0 实测确认 bot 进不了群，出现该字段视为异常场景，丢弃不处理
      // （硬约束3"只能私聊"）。
      this.logger.warn(`[wechat-longpoll] 收到群聊消息（groupId=${message.groupId}），协议上不支持群聊，丢弃`);
      return;
    }
    if (!message.fromUserId) {
      this.logger.warn("[wechat-longpoll] 消息缺 fromUserId，丢弃");
      return;
    }

    const dedupKey = `wechat:msg:${message.messageId ?? `${message.fromUserId}:${message.createTimeMs ?? "unknown"}`}`;
    const claimed = await this.dedupStore.tryClaim(dedupKey, DEFAULT_MESSAGE_DEDUP_TTL_SECONDS);
    if (!claimed) {
      this.logger.log(`[wechat-longpoll] 重复消息已去重跳过 key=${dedupKey}`);
      return;
    }

    if (message.contextToken) {
      this.adapter.noteInboundContextToken(message.fromUserId, message.contextToken);
    }

    // 只落日志/推进游标，不接 GLM/orchestrator（本卡边界，见文件头注释）。
    this.logger.log(
      `[wechat-longpoll] 收到消息 memberId=${memberId} from=${message.fromUserId} textLen=${message.text?.length ?? 0}`,
    );
    await this.adapter.dispatch({
      channel: "wechat_personal",
      eventType: "message_receive",
      eventId: message.messageId ?? dedupKey,
      occurredAt: message.createTimeMs ? new Date(message.createTimeMs) : new Date(),
      senderImUserId: message.fromUserId,
      messageId: message.messageId,
      text: message.text,
    });
  }
}
