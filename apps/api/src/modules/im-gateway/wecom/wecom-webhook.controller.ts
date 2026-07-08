import { Body, Controller, Get, Inject, Logger, Post, Query, Res } from "@nestjs/common";
import type { NormalizedImEvent, NormalizedImEventType } from "../im-channel-adapter.interface";
import { isRecord, type StatusSettableResponse } from "../im-gateway-http.util";
import {
  DEFAULT_MESSAGE_DEDUP_TTL_SECONDS,
  MESSAGE_DEDUP_STORE,
  type MessageDedupStore,
} from "../message-dedup.store";
import { VisibilityScope } from "../../privacy/decorators/visibility-scope.decorator";
import { WecomAdapter, type WecomCallbackParams } from "./wecom.adapter";

/** 企微被动消息推送的归一化字段（本任务范围：机器人消息/通知/基础任务交互，见《架构》§3.2 范围收敛）。 */
interface WecomInboundMessage {
  ToUserName?: string;
  FromUserName?: string;
  MsgType?: string;
  Content?: string;
  MsgId?: string;
  Event?: string;
  EventKey?: string;
  AgentID?: string;
}

function isWecomInboundMessage(value: unknown): value is WecomInboundMessage {
  return isRecord(value);
}

const EVENT_TYPE_MAP: Record<string, NormalizedImEventType> = {
  text: "message_receive",
  click: "card_action",
};

export interface EchoStrVerificationResult {
  httpStatus: 200 | 403;
  body: string;
}

export interface WecomEventHandlingResult {
  httpStatus: 200 | 403;
}

/**
 * 企业微信回调 HTTP 端点（《接口设计》§5.3、《任务卡》T37 交付物）：
 * - `GET /webhooks/wecom/events`：企微控制台首次配置回调 URL 时的 echostr 挑战应答。
 * - `POST /webhooks/wecom/events`：机器人消息/事件推送（企微不支持长连接，
 *   必须走公网 HTTPS 回调，《架构》§3.1 对比说明）。
 *
 * 本控制器不加 `@UseGuards`（企微服务器无法携带本系统 JWT），安全性完全依赖
 * `WecomAdapter` 的签名/解密校验（危险区不变量：未过校验的事件禁止进入下游）。
 *
 * 纯校验/归一化逻辑收在 `verifyUrlResult()`/`receiveEventResult()`（不依赖
 * Express `Response`，供 `im-gateway-dingtalk-wecom.spec.ts` 直接单测）；
 * `verifyUrl()`/`receiveEvent()` 两个路由方法只负责把结果里的 `httpStatus`
 * 真实写入 HTTP 响应状态码（`@Res({ passthrough: true })`——审计发现：早期
 * 版本只把 `httpStatus` 塞进 JSON 响应体、未调用 `res.status()`，实际线上
 * 对钉钉/企微服务器返回的永远是 200，与《任务卡》"签名/解密失败必须403拒绝"
 * 红线不符，此处订正，真实 boot + curl 验证见交付报告）。
 */
@Controller("webhooks/wecom/events")
export class WecomWebhookController {
  private readonly logger = new Logger(WecomWebhookController.name);

  constructor(
    private readonly adapter: WecomAdapter,
    @Inject(MESSAGE_DEDUP_STORE) private readonly dedupStore: MessageDedupStore,
  ) {}

  /**
   * `@VisibilityScope('PUBLIC')`（《数据模型》§16 强制标注，
   * `VisibilityScopeScannerService` 启动期扫描器要求全部路由显式声明）：
   * 本端点无可见性范围概念——请求方是企微服务器而非本系统登录用户，
   * 鉴权走 `WecomAdapter` 签名/解密校验而非 `JwtAuthGuard`/`VisibilityGuard`。
   */
  @Get()
  @VisibilityScope("PUBLIC")
  verifyUrl(@Query() query: unknown, @Res({ passthrough: true }) res?: StatusSettableResponse): string {
    const result = this.verifyUrlResult(query);
    res?.status(result.httpStatus);
    return result.body;
  }

  verifyUrlResult(query: unknown): EchoStrVerificationResult {
    const plain = this.adapter.verifyEchoStr(query);
    if (plain === null) {
      this.logger.warn("[wecom] echostr 挑战应答校验失败，已拒绝（403）");
      return { httpStatus: 403, body: "" };
    }
    return { httpStatus: 200, body: plain };
  }

  /**
   * `@VisibilityScope('PUBLIC')`（同 `verifyUrl()` 上方注释，本端点鉴权
   * 走 `WecomAdapter` 签名/解密校验而非 `JwtAuthGuard`/`VisibilityGuard`）。
   */
  @Post()
  @VisibilityScope("PUBLIC")
  async receiveEvent(
    @Query() query: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) res?: StatusSettableResponse,
  ): Promise<void> {
    const result = await this.receiveEventResult(query, body);
    res?.status(result.httpStatus);
  }

  async receiveEventResult(query: unknown, body: unknown): Promise<WecomEventHandlingResult> {
    const rawRequest: WecomCallbackParams | null =
      isWecomInboundMessage(query) && isWecomInboundMessage(body)
        ? ({ ...(query as object), ...(body as object) } as WecomCallbackParams)
        : null;

    const decoded = rawRequest ? this.adapter.verifyAndDecode(rawRequest) : null;
    if (!decoded) {
      this.logger.warn(
        "[wecom] 签名/解密校验未通过，事件已拒绝（403），未进入下游 bot/orchestrator",
      );
      return { httpStatus: 403 };
    }

    let inboundMessage: unknown;
    try {
      inboundMessage = JSON.parse(decoded.msg);
    } catch {
      inboundMessage = undefined;
    }
    if (!isWecomInboundMessage(inboundMessage)) {
      this.logger.warn("[wecom] 解密后消息体结构非法，已忽略（200，非签名问题）");
      return { httpStatus: 200 };
    }

    const normalizedType = inboundMessage.MsgType
      ? EVENT_TYPE_MAP[inboundMessage.MsgType]
      : undefined;
    if (!normalizedType) {
      this.logger.warn(
        `[wecom] 未支持的消息/事件类型 ${inboundMessage.MsgType ?? inboundMessage.Event}，已忽略`,
      );
      return { httpStatus: 200 };
    }

    if (normalizedType === "message_receive" && inboundMessage.MsgId) {
      const claimed = await this.dedupStore.tryClaim(
        `wecom:message_id:${inboundMessage.MsgId}`,
        DEFAULT_MESSAGE_DEDUP_TTL_SECONDS,
      );
      if (!claimed) {
        this.logger.debug(`[wecom] MsgId=${inboundMessage.MsgId} 重复推送，已丢弃`);
        return { httpStatus: 200 };
      }
    }

    const normalizedEvent: NormalizedImEvent = {
      channel: "wecom",
      eventType: normalizedType,
      eventId: inboundMessage.MsgId ?? `${inboundMessage.FromUserName ?? "unknown"}:${Date.now()}`,
      occurredAt: new Date(),
      senderImUserId: inboundMessage.FromUserName,
      messageId: inboundMessage.MsgId,
      text: normalizedType === "message_receive" ? inboundMessage.Content : undefined,
      cardActionValue:
        normalizedType === "card_action" ? { eventKey: inboundMessage.EventKey } : undefined,
    };

    await this.adapter.dispatch(normalizedEvent);
    return { httpStatus: 200 };
  }
}
