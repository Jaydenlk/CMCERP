// 微信个人号 ClawBot 渠道适配器 — 实现既有 `ImChannelAdapter` 接口（对齐
// `feishu.adapter.ts` 的适配器模式：`onEvent()` 注册回调、`dispatch()` 并发
// 广播给全部已注册 handler，供未来 W2/W3 接线时复用同一套挂载方式）。
//
// 本卡（W1）不注册任何 handler、不接 `bot/orchestrator/`——`onEvent()`/
// `dispatch()` 到此为止（任务书"本卡不接 GLM、不接 orchestrator 业务逻辑"），
// `wechat-longpoll-worker.service.ts` 目前只会调用 `dispatch()` 把收到的消息
// 广播出去（此时 `handlers` 数组为空，`Promise.all([])` 是安全的 no-op），
// 供交付验收时确认"落库/记日志但不回复"的骨架行为。
import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import type {
  CardPayload,
  ImChannelAdapter,
  ImTarget,
  MessagePayload,
  NormalizedImEvent,
  SendResult,
} from "../im-channel-adapter.interface";
import { resolveWechatIntegrationConfig } from "../../../config/external-integrations";
import { decodeWechatTokenEncryptionKey, decryptBotToken } from "./bot-token-cipher";
import { MemberWechatBinding } from "./entities/member-wechat-binding.entity";
import { WechatApiClient } from "./wechat-api.client";

type EventHandler = (event: NormalizedImEvent) => Promise<void>;

@Injectable()
export class WechatAdapter implements ImChannelAdapter {
  private readonly logger = new Logger(WechatAdapter.name);
  private readonly handlers: EventHandler[] = [];

  /**
   * 最近一条未消费的入站 `context_token`，按 `wechatUserId`（`ImTarget.imUserId`）
   * 索引，get-and-delete 一次性消费语义（硬约束3："一条入站→最多回一条，
   * 超发被静默丢弃且不报错"，`sendMessage()` 消费前必须先删除本 Map 条目，
   * 不给同一 token 被用两次的机会）。
   *
   * 进程内内存态，不跨进程/重启持久化——W2/W3 尚未接线，本卡范围内没有
   * "跨进程共享待回复 token"的真实需要；若未来需要，属于 W2/W3 接线时的
   * 设计范围，不在本卡预先造一个没有消费方验证过是否够用的持久化方案。
   */
  private readonly pendingContextTokens = new Map<string, string>();

  constructor(
    private readonly apiClient: WechatApiClient,
    @InjectRepository(MemberWechatBinding)
    private readonly bindingRepo: Repository<MemberWechatBinding>,
  ) {}

  onEvent(handler: EventHandler): void {
    this.handlers.push(handler);
  }

  /** 供 `wechat-longpoll-worker.service.ts` 在去重通过后转发归一化事件；
   * handler 相互独立并发触发，同 `feishu.adapter.ts` `dispatch()` 先例。 */
  async dispatch(event: NormalizedImEvent): Promise<void> {
    await Promise.all(this.handlers.map((handler) => handler(event)));
  }

  /** worker 收到带 `context_token` 的入站消息时调用，登记"这个人当前有一次
   * 可用的回复窗口"。 */
  noteInboundContextToken(wechatUserId: string, contextToken: string): void {
    this.pendingContextTokens.set(wechatUserId, contextToken);
  }

  /**
   * ⚠️ 送达红线（`wechat-api.client.ts` 头部"硬约束1"同一警告）：返回值
   * `success:true` 只代表"调用了 sendmessage 且服务端未明确拒绝"，**不代表
   * 消息真的送达**——未来任何调用方（W2/W3）都不得把这里的 `success:true`
   * 当作"已送达"结论展示给用户或驱动"已完成"状态机，`errorCode` 在这种
   * 情况下固定标注 `ACCEPTED_NO_DELIVERY_CONFIRMATION`，调用方必须按这个
   * 值识别出"这不是真正的成功确认"。
   */
  async sendMessage(target: ImTarget, payload: MessagePayload): Promise<SendResult> {
    if (!target.imUserId) {
      return { success: false, errorCode: "INVALID_TARGET" };
    }

    const contextToken = this.pendingContextTokens.get(target.imUserId);
    if (!contextToken) {
      // 硬约束2：无有效 context_token 时协议层必定 -14——直接短路，不发起
      // 一定会被拒绝的请求，错误信息也比协议层的 -14 更明确。
      return { success: false, errorCode: "NO_ACTIVE_CONTEXT_TOKEN" };
    }
    // 一次性消费：无论后续调用成败，先移除，杜绝同一 token 被消费两次。
    this.pendingContextTokens.delete(target.imUserId);

    const binding = await this.bindingRepo.findOne({
      where: { wechatUserId: target.imUserId, status: "ACTIVE" },
    });
    if (!binding) {
      return { success: false, errorCode: "NOT_BOUND" };
    }

    let botToken: string;
    try {
      const config = resolveWechatIntegrationConfig();
      const key = decodeWechatTokenEncryptionKey(config.tokenEncryptionKeyBase64);
      botToken = decryptBotToken(binding.botTokenCiphertext, key, binding.id);
    } catch (error) {
      this.logger.error(
        `[wechat] 解密 bot_token 失败，bindingId=${binding.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { success: false, errorCode: "TOKEN_DECRYPT_FAILED" };
    }

    const config = resolveWechatIntegrationConfig();
    const baseUrl = binding.apiBaseUrl ? new URL(binding.apiBaseUrl) : config.apiBaseUrl;
    const outcome = await this.apiClient.sendMessage({
      baseUrl,
      botToken,
      toUserId: target.imUserId,
      contextToken,
      text: payload.text,
    });

    switch (outcome.kind) {
      case "server_rejected":
        return {
          success: false,
          errorCode: outcome.errcode !== undefined ? String(outcome.errcode) : "SERVER_REJECTED",
        };
      case "network_error_or_timeout":
        return { success: false, errorCode: "NETWORK_ERROR_OR_TIMEOUT" };
      case "accepted_no_error_signal":
        return { success: true, errorCode: "ACCEPTED_NO_DELIVERY_CONFIRMATION" };
    }
  }

  /**
   * 微信协议无富交互卡片（docs/16 §1"无富交互卡片"，W0 未发现相反证据）。
   * 明确返回不支持，**不静默降级为纯文本**——调用方传入的 `card` JSON 里
   * 可能含按钮/交互态这些文本永远表达不了的语义，伪造"已用另一种形式送达"
   * 比诚实报错更危险（任务书质量红线"不许假装送达"同一精神）。
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async sendCard(target: ImTarget, card: CardPayload): Promise<SendResult> {
    return { success: false, errorCode: "UNSUPPORTED_CHANNEL_CAPABILITY" };
  }

  /**
   * 微信侧没有 webhook 回调——全部消息经本模块自己发起的 `getUpdates` 长轮询
   * 获取（`wechat-longpoll-worker.service.ts`），不存在"外部可任意构造请求
   * 打到一个公开 HTTP 入口"的攻击面（同 `feishu.adapter.ts` `verifyAndDecode()`
   * long_connection 分支"信任边界是事件到达这一事实本身"的同一论证——本
   * 模块没有为微信开放任何 controller/webhook 路由）。本方法保留仅为满足
   * `ImChannelAdapter` 接口契约，用最小类型守卫防误用，不做签名验证（协议
   * 上根本没有签名可验，伪造"验证通过"比诚实说明"这里不适用"更危险）。
   */
  verifySignature(rawRequest: unknown): boolean {
    return (
      typeof rawRequest === "object" && rawRequest !== null && "fromUserId" in rawRequest
    );
  }
}
