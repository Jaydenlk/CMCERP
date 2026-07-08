import { Body, Controller, Inject, Logger, Post, Res } from "@nestjs/common";
import type { NormalizedImEvent, NormalizedImEventType } from "../im-channel-adapter.interface";
import { isRecord, type StatusSettableResponse } from "../im-gateway-http.util";
import {
  DEFAULT_MESSAGE_DEDUP_TTL_SECONDS,
  MESSAGE_DEDUP_STORE,
  type MessageDedupStore,
} from "../message-dedup.store";
import { VisibilityScope } from "../../privacy/decorators/visibility-scope.decorator";
import { DingtalkAdapter, isDingtalkCallbackParams } from "./dingtalk.adapter";

/** 钉钉机器人消息回调解密后的消息体（本任务范围：机器人消息/通知/基础任务交互，见《架构》§3.2 范围收敛）。 */
interface DingtalkInboundMessage {
  msgId?: string;
  senderStaffId?: string;
  conversationId?: string;
  msgtype?: string;
  text?: { content?: string };
  actionCard?: Record<string, unknown>;
}

function isDingtalkInboundMessage(value: unknown): value is DingtalkInboundMessage {
  return isRecord(value);
}

const EVENT_TYPE_MAP: Record<string, NormalizedImEventType> = {
  text: "message_receive",
};

export interface DingtalkEventHandlingResult {
  httpStatus: 200 | 403;
}

/**
 * 钉钉 HTTP 回调兜底端点（《接口设计》§5.2、《任务卡》T37 交付物）：
 * `POST /webhooks/dingtalk/events`。
 *
 * 《架构》§3.1/《接口设计》§5.2 拍板 Stream 长连接优先，本控制器承载"兜底"
 * 一侧——Stream 模式需要真实 `DINGTALK_APP_KEY`/`DINGTALK_APP_SECRET` 建立
 * 出站 WebSocket 连接，今晚无真实凭证场景下无法验证 Stream 路径本身，本任务
 * 落地 HTTP 回调路径的签名校验/去重/归一化逻辑（与 Stream 共享同一套
 * `DingtalkAdapter.verifyAndDecode`/`dispatch`，未来接入 Stream SDK 只需
 * 新增一个长连接订阅器类复用本类已有校验逻辑，不改变本文件）。
 *
 * 本控制器不加 `@UseGuards`（钉钉服务器无法携带本系统 JWT），安全性完全依赖
 * `DingtalkAdapter` 的签名/解密校验（危险区不变量：未过校验的事件禁止进入下游）。
 *
 * 纯校验/归一化逻辑收在 `receiveEventResult()`（不依赖 Express `Response`，
 * 供 `im-gateway-dingtalk-wecom.spec.ts` 直接单测）；`receiveEvent()` 路由
 * 方法只负责把结果里的 `httpStatus` 真实写入 HTTP 响应状态码
 * （`@Res({ passthrough: true })`——同 `wecom-webhook.controller.ts` 订正
 * 说明：早期版本只把 `httpStatus` 塞进 JSON 响应体、未调用 `res.status()`，
 * 真实 boot + curl 验证发现实际线上永远返回 200，此处订正）。
 */
@Controller("webhooks/dingtalk/events")
export class DingtalkWebhookController {
  private readonly logger = new Logger(DingtalkWebhookController.name);

  constructor(
    private readonly adapter: DingtalkAdapter,
    @Inject(MESSAGE_DEDUP_STORE) private readonly dedupStore: MessageDedupStore,
  ) {}

  /**
   * `@VisibilityScope('PUBLIC')`（《数据模型》§16 强制标注，
   * `VisibilityScopeScannerService` 启动期扫描器要求全部路由显式声明）：
   * 本端点无可见性范围概念——请求方是钉钉服务器而非本系统登录用户，
   * 鉴权走 `DingtalkAdapter` 签名/解密校验而非 `JwtAuthGuard`/`VisibilityGuard`。
   */
  @Post()
  @VisibilityScope("PUBLIC")
  async receiveEvent(
    @Body() body: unknown,
    @Res({ passthrough: true }) res?: StatusSettableResponse,
  ): Promise<void> {
    const result = await this.receiveEventResult(body);
    res?.status(result.httpStatus);
  }

  async receiveEventResult(body: unknown): Promise<DingtalkEventHandlingResult> {
    const rawRequest = isDingtalkCallbackParams(body) ? body : null;
    const decoded = rawRequest ? this.adapter.verifyAndDecode(rawRequest) : null;
    if (!decoded) {
      this.logger.warn(
        "[dingtalk] 签名/解密校验未通过，事件已拒绝（403），未进入下游 bot/orchestrator",
      );
      return { httpStatus: 403 };
    }

    let inboundMessage: unknown;
    try {
      inboundMessage = JSON.parse(decoded.msg);
    } catch {
      inboundMessage = undefined;
    }
    if (!isDingtalkInboundMessage(inboundMessage)) {
      this.logger.warn("[dingtalk] 解密后消息体结构非法，已忽略（200，非签名问题）");
      return { httpStatus: 200 };
    }

    const normalizedType = inboundMessage.msgtype
      ? EVENT_TYPE_MAP[inboundMessage.msgtype]
      : undefined;
    if (!normalizedType) {
      this.logger.warn(`[dingtalk] 未支持的消息类型 ${inboundMessage.msgtype}，已忽略`);
      return { httpStatus: 200 };
    }

    if (inboundMessage.msgId) {
      const claimed = await this.dedupStore.tryClaim(
        `dingtalk:message_id:${inboundMessage.msgId}`,
        DEFAULT_MESSAGE_DEDUP_TTL_SECONDS,
      );
      if (!claimed) {
        this.logger.debug(`[dingtalk] msgId=${inboundMessage.msgId} 重复推送，已丢弃`);
        return { httpStatus: 200 };
      }
    }

    const normalizedEvent: NormalizedImEvent = {
      channel: "dingtalk",
      eventType: normalizedType,
      eventId: inboundMessage.msgId ?? `${inboundMessage.senderStaffId ?? "unknown"}:${Date.now()}`,
      occurredAt: new Date(),
      senderImUserId: inboundMessage.senderStaffId,
      chatId: inboundMessage.conversationId,
      messageId: inboundMessage.msgId,
      text: inboundMessage.text?.content,
    };

    await this.adapter.dispatch(normalizedEvent);
    return { httpStatus: 200 };
  }
}
