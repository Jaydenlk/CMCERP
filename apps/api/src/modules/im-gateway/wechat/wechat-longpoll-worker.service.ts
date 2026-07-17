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
import { decidePollOutcome } from "./wechat-longpoll-policy";
import { WechatPollLeaseService } from "./wechat-poll-lease.service";
import { WechatAdapter } from "./wechat.adapter";

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

@Injectable()
export class WechatLongpollWorkerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(WechatLongpollWorkerService.name);
  /** 本进程实例标识，用作轮询租约的 owner 值（`WechatPollLeaseService`）。 */
  private readonly instanceId = `${process.pid}-${randomUUID()}`;
  private readonly activeLoops = new Map<string, AbortController>();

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
  }

  onModuleDestroy(): void {
    for (const controller of this.activeLoops.values()) {
      controller.abort();
    }
    this.activeLoops.clear();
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
        this.logger.error(
          `[wechat-longpoll] 轮询循环异常退出 bindingId=${bindingId}: ${error instanceof Error ? error.message : String(error)}`,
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
    while (!signal.aborted) {
      const binding = await this.bindingRepo.findOne({ where: { id: bindingId } });
      if (!binding || binding.status !== "ACTIVE") {
        this.logger.log(`[wechat-longpoll] 绑定 ${bindingId} 已非 ACTIVE，停止轮询`);
        return;
      }

      const claimed = await this.leaseService.claim(bindingId, this.instanceId);
      if (!claimed) {
        this.logger.warn(
          `[wechat-longpoll] 绑定 ${bindingId} 轮询租约被其他实例持有，本实例放弃（单轮询者约束）`,
        );
        return;
      }

      if (binding.pollingPausedUntil && binding.pollingPausedUntil.getTime() > Date.now()) {
        await sleep(binding.pollingPausedUntil.getTime() - Date.now(), signal);
        continue; // 醒来后回到循环顶部重新读取最新状态+重新抢占租约
      }

      let botToken: string;
      let apiBaseUrl: URL;
      try {
        const config = resolveWechatIntegrationConfig();
        const key = decodeWechatTokenEncryptionKey(config.tokenEncryptionKeyBase64);
        botToken = decryptBotToken(binding.botTokenCiphertext, key);
        apiBaseUrl = binding.apiBaseUrl ? new URL(binding.apiBaseUrl) : config.apiBaseUrl;
      } catch (error) {
        this.logger.error(
          `[wechat-longpoll] 绑定 ${bindingId} 配置/解密失败，停止轮询: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }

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
        await sleep(2_000, signal);
        continue;
      }

      // decision.kind === "ok"
      for (const message of result.messages) {
        await this.handleInboundMessage(binding.memberId, message);
      }
      if (result.nextCursor !== undefined && result.nextCursor !== binding.getUpdatesCursor) {
        await this.bindingRepo.update(bindingId, { getUpdatesCursor: result.nextCursor });
      }
      // 官方保活姿势=零延迟立即发下一次（不 sleep），见文件头注释。
    }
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
