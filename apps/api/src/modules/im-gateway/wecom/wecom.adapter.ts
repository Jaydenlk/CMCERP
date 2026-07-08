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
 * 企业微信回调请求体（`POST /webhooks/wecom/events`，《接口设计》§5.3）中携带
 * 校验用的四个查询参数，统一收作一个类型供 `verifySignature`/`verifyEchoStr` 复用。
 */
export interface WecomCallbackParams {
  msg_signature: string;
  timestamp: string;
  nonce: string;
  /** POST 事件推送场景：请求体 XML/JSON 中的密文字段 */
  encrypt?: string;
  /** GET URL 验证场景：查询参数中的密文挑战串 */
  echostr?: string;
}

function isWecomCallbackParams(value: unknown): value is WecomCallbackParams {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.msg_signature === "string" &&
    typeof record.timestamp === "string" &&
    typeof record.nonce === "string" &&
    (record.encrypt === undefined || typeof record.encrypt === "string") &&
    (record.echostr === undefined || typeof record.echostr === "string")
  );
}

type EventHandler = (event: NormalizedImEvent) => Promise<void>;

/**
 * 企业微信渠道适配器（《架构》§3.2 范围收敛：机器人消息/通知/基础任务交互三项，
 * 不实现多维表格/云文档/日历同步）。
 *
 * 企业微信不支持长连接，必须走公网 HTTPS 回调（《架构》§3.1 对比、《接口设计》§5.3），
 * 故本适配器不含类似飞书 `feishu-event-subscriber.ts` 的长连接客户端，校验/解密逻辑
 * 由 `wecom-webhook.controller.ts` 在收到 HTTP 请求后调用本类方法。
 *
 * 签名/加解密算法详见 `../wechat-style-crypto.ts` 头部注释与官方引用来源；
 * 密钥来自 `WECOM_TOKEN`/`WECOM_ENCODING_AES_KEY`/`WECOM_CORP_ID`（《架构》§7 登记
 * `WECOM_CORP_ID`/`WECOM_APP_SECRET` 用于发送消息鉴权，`WECOM_TOKEN`/
 * `WECOM_ENCODING_AES_KEY` 为回调加解密专用凭证，企微后台"接收消息"配置页单独
 * 生成，二者不可混用）。
 */
@Injectable()
export class WecomAdapter implements ImChannelAdapter {
  private readonly logger = new Logger(WecomAdapter.name);
  private readonly handlers: EventHandler[] = [];

  async sendMessage(target: ImTarget, payload: MessagePayload): Promise<SendResult> {
    return this.sendRaw(target, { msgtype: "text", text: { content: payload.text } });
  }

  async sendCard(target: ImTarget, card: CardPayload): Promise<SendResult> {
    return this.sendRaw(target, { msgtype: "template_card", template_card: card.card });
  }

  onEvent(handler: EventHandler): void {
    this.handlers.push(handler);
  }

  /** 供 `wecom-webhook.controller.ts` 在校验/去重通过后转发标准化事件（同 T08 FeishuAdapter.dispatch 惯例）。 */
  async dispatch(event: NormalizedImEvent): Promise<void> {
    await Promise.all(this.handlers.map((handler) => handler(event)));
  }

  /**
   * 危险区方法：`POST /webhooks/wecom/events` 入站事件校验。
   * 未通过校验（签名不符/解密失败/凭证未配置）一律返回 `false`，
   * 调用方据此直接 403 拒绝，不进入下游业务处理
   * （《架构》§5 各渠道适配器 verifySignature 危险区不变量、《任务卡》T37 禁止触碰清单）。
   */
  verifySignature(rawRequest: unknown): boolean {
    return this.verifyAndDecode(rawRequest) !== null;
  }

  /**
   * 校验并解密企业微信入站事件，供 controller 在校验通过后直接复用解密结果，
   * 避免 `verifySignature()` 与后续处理各自重复一次 AES 解密。
   * 未通过校验统一返回 `null`。委托给 `verifyAndDecodeField()`（校验 `encrypt` 字段），
   * 与 `verifyEchoStr()`（校验 `echostr` 字段）共享同一套 fail-closed/签名重算逻辑，
   * 避免两处各自实现一份（仅挑战字段名不同）。
   */
  verifyAndDecode(rawRequest: unknown): { msg: string; receiveId: string } | null {
    return this.verifyAndDecodeField(rawRequest, "encrypt");
  }

  /**
   * `GET /webhooks/wecom/events`（echostr 挑战应答，《接口设计》§5.3）：签名校验通过后
   * 返回解密后的 `echostr` 明文（原样作为 HTTP 响应体），供企微控制台标记验证通过；
   * 校验失败返回 `null`，controller 据此不回应（或 403）。
   */
  verifyEchoStr(rawRequest: unknown): string | null {
    return this.verifyAndDecodeField(rawRequest, "echostr")?.msg ?? null;
  }

  /**
   * 校验规则（依据企业微信官方文档《加解密方案说明》，详见任务交付报告"关键决定"），
   * `challengeField` 区分 `verifyAndDecode`（校验/解密 `encrypt`）与
   * `verifyEchoStr`（校验/解密 `echostr`）两个使用场景，二者签名重算与
   * fail-closed 策略完全一致，仅参与签名计算与解密的字段名不同：
   * 1. `WECOM_TOKEN`/`WECOM_ENCODING_AES_KEY` 未配置（无真实凭证的本地/测试环境）
   *    时采用 fail-closed 策略：一律拒绝，不得因缺失凭证而放行未校验事件。
   * 2. 重新计算 `msg_signature`（`computeMsgSignature(token, timestamp, nonce, <challengeField>)`），
   *    与请求携带值不一致 → 拒绝。
   * 3. 用 `WECOM_ENCODING_AES_KEY` AES 解密 `<challengeField>`，解密失败 → 拒绝。
   */
  private verifyAndDecodeField(
    rawRequest: unknown,
    challengeField: "encrypt" | "echostr",
  ): { msg: string; receiveId: string } | null {
    const token = process.env.WECOM_TOKEN;
    const encodingAesKey = process.env.WECOM_ENCODING_AES_KEY;
    if (!token || !encodingAesKey) {
      this.logger.warn(
        "[wecom] WECOM_TOKEN/WECOM_ENCODING_AES_KEY 未配置，按 fail-closed 策略拒绝全部入站事件" +
          "（无真实凭证时不得放行未校验事件，见《任务卡》T37 STOP点与红线）",
      );
      return null;
    }

    if (!isWecomCallbackParams(rawRequest)) {
      return null;
    }
    const challengeValue = rawRequest[challengeField];
    if (typeof challengeValue !== "string") {
      return null;
    }

    const expectedSignature = computeMsgSignature(
      token,
      rawRequest.timestamp,
      rawRequest.nonce,
      challengeValue,
    );
    if (expectedSignature !== rawRequest.msg_signature) {
      return null;
    }

    return decryptWechatStylePayload(encodingAesKey, challengeValue);
  }

  private async sendRaw(
    target: ImTarget,
    body: Record<string, unknown>,
  ): Promise<SendResult> {
    const touser = target.imUserId ?? target.chatId;
    if (!touser) {
      return { success: false, errorCode: "INVALID_TARGET" };
    }

    const corpId = process.env.WECOM_CORP_ID;
    const appSecret = process.env.WECOM_APP_SECRET;
    if (!corpId || !appSecret) {
      this.logger.error(
        "[wecom] 发送消息需要 WECOM_CORP_ID/WECOM_APP_SECRET" +
          "（《架构》§7 已登记，当前 .env 未配置，真实发送验证留 EXT3/EXT4）",
      );
      return { success: false, errorCode: "MISSING_CREDENTIALS" };
    }

    try {
      const accessToken = await this.getAccessToken(corpId, appSecret);
      if (!accessToken) {
        return { success: false, errorCode: "TOKEN_FETCH_FAILED" };
      }
      const response = await fetch(
        `https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${accessToken}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ touser, ...body }),
        },
      );
      const data = (await response.json()) as { errcode?: number; msgid?: string };
      if (data.errcode !== undefined && data.errcode !== 0) {
        return { success: false, errorCode: String(data.errcode) };
      }
      return { success: true, messageId: data.msgid };
    } catch (error) {
      this.logger.error(
        `[wecom] 发送消息失败: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { success: false, errorCode: "SEND_FAILED" };
    }
  }

  private getAccessToken(corpId: string, appSecret: string): Promise<string | undefined> {
    return fetchOpenApiAccessToken(
      `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${corpId}&corpsecret=${appSecret}`,
      "[wecom]",
      this.logger,
    );
  }
}
