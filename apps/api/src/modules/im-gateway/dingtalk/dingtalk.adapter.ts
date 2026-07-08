import { Injectable, Logger } from "@nestjs/common";
import type {
  CardPayload,
  ImChannelAdapter,
  ImTarget,
  MessagePayload,
  NormalizedImEvent,
  SendResult,
} from "../im-channel-adapter.interface";
import { fetchOpenApiAccessToken } from "../im-gateway-http.util";
import { computeMsgSignature, decryptWechatStylePayload } from "../wechat-style-crypto";

/**
 * 钉钉 HTTP 回调请求携带的校验字段（《接口设计》§5.2 `POST /webhooks/dingtalk/events`
 * 兜底路径）。字段名与企微不同（`signature` 而非 `msg_signature`，无独立
 * echostr GET 验证步骤——钉钉事件订阅无需单独的 URL 验证请求，`signature`
 * 校验规则与企微完全一致，来源：钉钉官方参考实现
 * `open-dingtalk/dingtalk-callback-Crypto`，逐字段核对见 `../wechat-style-crypto.ts`
 * 头部注释）。
 */
export interface DingtalkCallbackParams {
  signature: string;
  timestamp: string;
  nonce: string;
  encrypt: string;
}

/** 导出供 `dingtalk-webhook.controller.ts` 复用，避免同一结构校验逻辑两处各写一份。 */
export function isDingtalkCallbackParams(value: unknown): value is DingtalkCallbackParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.signature === "string" &&
    typeof record.timestamp === "string" &&
    typeof record.nonce === "string" &&
    typeof record.encrypt === "string"
  );
}

type EventHandler = (event: NormalizedImEvent) => Promise<void>;

/**
 * 钉钉渠道适配器（《架构》§3.2 范围收敛：机器人消息/通知/基础任务交互三项，
 * 不实现多维表格/云文档/日历同步）。
 *
 * 《接口设计》§5.2 拍板"Stream 长连接（优先，若稳定性达标）或 HTTP 回调兜底"
 * 二选一。本任务（T37）夜间 mock 范围内不引入官方 Stream SDK
 * （`dingtalk-stream-sdk-nodejs`，需真实 `DINGTALK_APP_KEY`/`DINGTALK_APP_SECRET`
 * 建立出站 WebSocket 连接才能验证连通性，无真实凭证时无法验证 Stream 路径本身），
 * 本类落地 HTTP 回调兜底路径的签名校验/解密逻辑（与 Stream 模式共享同一套
 * `ImChannelAdapter` 契约与归一化事件类型，未来接入 Stream SDK 时只需新增
 * 一个长连接订阅器类调用本类已有的 `verifyAndDecode`/`dispatch`，不改变
 * 本文件对外签名——同 T08 飞书 `FeishuEventSubscriber` 与 `FeishuAdapter`
 * 的分层方式）。真实 Stream 连通性验证留 EXT3（见任务卡 STOP 点）。
 *
 * 签名/加解密算法详见 `../wechat-style-crypto.ts`；密钥来自
 * `DINGTALK_CALLBACK_TOKEN`/`DINGTALK_ENCODING_AES_KEY`（回调加解密专用，
 * 钉钉开发者后台"事件订阅"配置页单独生成）与 `DINGTALK_APP_KEY`/
 * `DINGTALK_APP_SECRET`（《架构》§7 已登记，用于发送消息鉴权与作为
 * receiveId 校验）。
 */
@Injectable()
export class DingtalkAdapter implements ImChannelAdapter {
  private readonly logger = new Logger(DingtalkAdapter.name);
  private readonly handlers: EventHandler[] = [];

  async sendMessage(target: ImTarget, payload: MessagePayload): Promise<SendResult> {
    return this.sendRaw(target, { msgtype: "text", text: { content: payload.text } });
  }

  async sendCard(target: ImTarget, card: CardPayload): Promise<SendResult> {
    return this.sendRaw(target, { msgtype: "actionCard", actionCard: card.card });
  }

  onEvent(handler: EventHandler): void {
    this.handlers.push(handler);
  }

  /** 供 HTTP 回调 controller（或未来 Stream 订阅器）在校验/去重通过后转发标准化事件。 */
  async dispatch(event: NormalizedImEvent): Promise<void> {
    await Promise.all(this.handlers.map((handler) => handler(event)));
  }

  /**
   * 危险区方法：`POST /webhooks/dingtalk/events` 入站事件校验。
   * 未通过校验一律返回 `false`，调用方据此直接 403 拒绝，不进入下游业务处理
   * （《架构》§5 各渠道适配器 verifySignature 危险区不变量、《任务卡》T37 禁止触碰清单）。
   */
  verifySignature(rawRequest: unknown): boolean {
    return this.verifyAndDecode(rawRequest) !== null;
  }

  /**
   * 校验并解密钉钉 HTTP 回调入站事件。校验规则同企微（同一算法来源）：
   * 1. `DINGTALK_CALLBACK_TOKEN`/`DINGTALK_ENCODING_AES_KEY` 未配置时
   *    fail-closed：一律拒绝。
   * 2. 重新计算 `signature`，与请求携带值不一致 → 拒绝。
   * 3. AES 解密 `encrypt` 字段失败 → 拒绝。
   */
  verifyAndDecode(rawRequest: unknown): { msg: string; receiveId: string } | null {
    const token = process.env.DINGTALK_CALLBACK_TOKEN;
    const encodingAesKey = process.env.DINGTALK_ENCODING_AES_KEY;
    if (!token || !encodingAesKey) {
      this.logger.warn(
        "[dingtalk] DINGTALK_CALLBACK_TOKEN/DINGTALK_ENCODING_AES_KEY 未配置，按 fail-closed 策略" +
          "拒绝全部入站事件（无真实凭证时不得放行未校验事件，见《任务卡》T37 STOP点与红线）",
      );
      return null;
    }

    if (!isDingtalkCallbackParams(rawRequest)) {
      return null;
    }

    const expectedSignature = computeMsgSignature(
      token,
      rawRequest.timestamp,
      rawRequest.nonce,
      rawRequest.encrypt,
    );
    if (expectedSignature !== rawRequest.signature) {
      return null;
    }

    return decryptWechatStylePayload(encodingAesKey, rawRequest.encrypt);
  }

  private async sendRaw(target: ImTarget, msg: Record<string, unknown>): Promise<SendResult> {
    const userId = target.imUserId;
    const chatId = target.chatId;
    if (!userId && !chatId) {
      return { success: false, errorCode: "INVALID_TARGET" };
    }

    const appKey = process.env.DINGTALK_APP_KEY;
    const appSecret = process.env.DINGTALK_APP_SECRET;
    if (!appKey || !appSecret) {
      this.logger.error(
        "[dingtalk] 发送消息需要 DINGTALK_APP_KEY/DINGTALK_APP_SECRET" +
          "（《架构》§7 已登记，当前 .env 未配置，真实发送验证留 EXT3）",
      );
      return { success: false, errorCode: "MISSING_CREDENTIALS" };
    }

    try {
      const accessToken = await this.getAccessToken(appKey, appSecret);
      if (!accessToken) {
        return { success: false, errorCode: "TOKEN_FETCH_FAILED" };
      }
      const response = await fetch(
        `https://oapi.dingtalk.com/topapi/message/corpconversation/asyncsend_v2?access_token=${accessToken}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agent_id: appKey,
            userid_list: userId,
            chatid: chatId,
            msg,
          }),
        },
      );
      const data = (await response.json()) as { errcode?: number; task_id?: number };
      if (data.errcode !== undefined && data.errcode !== 0) {
        return { success: false, errorCode: String(data.errcode) };
      }
      return { success: true, messageId: data.task_id !== undefined ? String(data.task_id) : undefined };
    } catch (error) {
      this.logger.error(
        `[dingtalk] 发送消息失败: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { success: false, errorCode: "SEND_FAILED" };
    }
  }

  private getAccessToken(appKey: string, appSecret: string): Promise<string | undefined> {
    return fetchOpenApiAccessToken(
      `https://oapi.dingtalk.com/gettoken?appkey=${appKey}&appsecret=${appSecret}`,
      "[dingtalk]",
      this.logger,
    );
  }
}
