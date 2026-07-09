import { timingSafeEqual } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { AESCipher, Client, Domain } from "@larksuiteoapi/node-sdk";
import type {
  CardPayload,
  ImChannelAdapter,
  ImTarget,
  MessagePayload,
  NormalizedImEvent,
  SendResult,
} from "../im-channel-adapter.interface";

/**
 * 飞书事件订阅 schema 2.0 的 `header` 字段（已从原始 snake_case 转为本文件
 * 内部使用的驼峰命名；官方字段定义与示例见文档来源，§「关键决定」引用）。
 */
export interface FeishuEventHeader {
  eventId: string;
  token: string;
  eventType: string;
  createTime?: string;
  tenantKey?: string;
  appId?: string;
}

/** 解码（必要时先解密）后的飞书事件信封；`event` 字段结构随 `header.eventType` 而不同 */
export interface FeishuEventEnvelope {
  header: FeishuEventHeader;
  event: unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 解码飞书长连接推送的原始事件 body：
 * - 若配置了 Encrypt Key 且 body 含 `encrypt` 字段（字符串密文）：用
 *   `AESCipher`（`@larksuiteoapi/node-sdk` 导出，算法见「关键决定」引用的
 *   官方文档：AES-256-CBC，key = sha256(encryptKey)，iv = 密文 base64
 *   解码后的前 16 字节）解密后再 `JSON.parse`。
 * - 否则要求 body 本身即 schema 2.0 结构 `{ schema: "2.0", header, event }`。
 * - 任一步骤失败（非法结构/解密失败/JSON 格式错误）一律返回 `null`，
 *   由调用方（`verifySignature`/`FeishuEventSubscriber`）按校验失败处理。
 *
 * 本函数不做 Verification Token 比对（仅负责"拿到可信前需要的明文结构"），
 * Token 比对固定收口在 `FeishuAdapter.verifySignature()` 一处，避免校验
 * 逻辑分散到两个文件造成不一致（危险区不变量，见《架构》§5）。
 */
export function decodeFeishuEventEnvelope(
  rawRequest: unknown,
): FeishuEventEnvelope | null {
  if (!isRecord(rawRequest)) {
    return null;
  }

  let plain: Record<string, unknown>;
  if (typeof rawRequest.encrypt === "string") {
    const encryptKey = process.env.FEISHU_ENCRYPT_KEY;
    if (!encryptKey) {
      return null;
    }
    let decryptedText: string;
    try {
      decryptedText = new AESCipher(encryptKey).decrypt(rawRequest.encrypt);
    } catch {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(decryptedText);
    } catch {
      return null;
    }
    if (!isRecord(parsed)) {
      return null;
    }
    plain = parsed;
  } else {
    plain = rawRequest;
  }

  // 本项目仅登记 schema 2.0 事件结构（《接口设计》§5.1 示例即 2.0），
  // 不支持/不兼容旧版 schema 1.0（无 `schema` 字段、`token`/`type` 在顶层）。
  if (plain.schema !== "2.0") {
    return null;
  }
  const header = plain.header;
  if (!isRecord(header)) {
    return null;
  }
  const eventId = header.event_id;
  const token = header.token;
  const eventType = header.event_type;
  if (
    typeof eventId !== "string" ||
    typeof token !== "string" ||
    typeof eventType !== "string"
  ) {
    return null;
  }

  return {
    header: {
      eventId,
      token,
      eventType,
      createTime:
        typeof header.create_time === "string" ? header.create_time : undefined,
      tenantKey:
        typeof header.tenant_key === "string" ? header.tenant_key : undefined,
      appId: typeof header.app_id === "string" ? header.app_id : undefined,
    },
    event: plain.event,
  };
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

type EventHandler = (event: NormalizedImEvent) => Promise<void>;

/**
 * 飞书渠道适配器（《架构》§3.1/§3.2）。本文件内部可以自由使用
 * `@larksuiteoapi/node-sdk` 的类型（`Client`/`AESCipher`/`Domain`），
 * 但 `ImChannelAdapter` 接口本身（见 `../im-channel-adapter.interface.ts`）
 * 与本类对外暴露的方法签名一律只使用该文件导出的通用类型，不得泄露
 * SDK 类型到接口签名之外（《任务卡》T08 禁止触碰清单第一条）。
 */
@Injectable()
export class FeishuAdapter implements ImChannelAdapter {
  private readonly logger = new Logger(FeishuAdapter.name);
  private readonly handlers: EventHandler[] = [];
  private client: Client | undefined;

  async sendMessage(target: ImTarget, payload: MessagePayload): Promise<SendResult> {
    return this.sendRaw(target, "text", JSON.stringify({ text: payload.text }));
  }

  async sendCard(target: ImTarget, card: CardPayload): Promise<SendResult> {
    return this.sendRaw(target, "interactive", JSON.stringify(card.card));
  }

  onEvent(handler: EventHandler): void {
    this.handlers.push(handler);
  }

  /**
   * 供 `feishu-event-subscriber.ts` 在签名校验与去重都通过之后转发标准化事件；
   * 不对外导出为 `ImChannelAdapter` 接口方法（接口只声明 `onEvent` 用于注册），
   * `bot/orchestrator/` 等下游只应通过 `onEvent` 注册回调，不应直接调用本方法。
   * 各 handler 相互独立，并发触发（而非逐个 await），避免后续多个下游模块
   * （`bot/orchestrator/`、`notification/`）都注册后互相排队等待。
   */
  async dispatch(event: NormalizedImEvent): Promise<void> {
    await Promise.all(this.handlers.map((handler) => handler(event)));
  }

  /**
   * 危险区方法：未通过校验的事件必须返回 `false`，调用方（见
   * `feishu-event-subscriber.ts`）据此直接拒绝，不得进入下游
   * `bot/orchestrator/`（《架构》§5 各渠道适配器 `verifySignature` 危险区不变量）。
   * 内部委托给 `verifyAndDecode()`，避免与后续处理各自重复解密/解析一次。
   */
  verifySignature(rawRequest: unknown): boolean {
    return this.verifyAndDecode(rawRequest) !== null;
  }

  /**
   * 校验并解码飞书入站事件，供 `feishu-event-subscriber.ts` 在校验通过后
   * 直接复用解码结果（避免 `verifySignature()`——为满足 `ImChannelAdapter`
   * 接口的布尔返回契约——与后续处理各自重复一次 AES 解密 + JSON.parse）。
   * 未通过校验统一返回 `null`，语义与 `verifySignature()` 返回 `false` 一致。
   *
   * 校验规则（依据官方文档，详见任务交付报告"关键决定"引用来源）：
   * 1. 若 body 含 `encrypt` 字段：用 `FEISHU_ENCRYPT_KEY` 解密失败 → 拒绝。
   * 2. 解码后的 `header.token` 必须与 `FEISHU_VERIFICATION_TOKEN` 完全一致
   *    （常量时间比较，避免时序旁路）。
   * 3. `FEISHU_VERIFICATION_TOKEN` 未配置（无真实凭证的本地/测试环境）时
   *    采用 fail-closed 策略：一律拒绝，不得因缺失凭证而放行未校验事件。
   */
  verifyAndDecode(rawRequest: unknown): FeishuEventEnvelope | null {
    const verificationToken = process.env.FEISHU_VERIFICATION_TOKEN;
    if (!verificationToken) {
      this.logger.warn(
        "[feishu] FEISHU_VERIFICATION_TOKEN 未配置，按 fail-closed 策略拒绝全部入站事件" +
          "（无真实凭证时不得放行未校验事件，见《任务卡》T08 STOP点与红线）",
      );
      return null;
    }

    const envelope = decodeFeishuEventEnvelope(rawRequest);
    if (!envelope) {
      return null;
    }
    if (!timingSafeEqualStrings(envelope.header.token, verificationToken)) {
      return null;
    }
    return envelope;
  }

  /**
   * 添加消息表情回复（《任务卡》T28 参照用户确认跑通的 PrismV3
   * `im_feishu.py` `add_reaction`：飞书 `POST /open-apis/im/v1/messages/
   * :message_id/reactions`，SDK 暴露为 `client.im.messageReaction.create`，
   * 与 `sendRaw()` 用同一个已鉴权 `Client` 实例，不额外发明 HTTP 封装）。
   * 用于 `bot/orchestrator/` 收到消息后立即回 👀（EYES）表示"处理中"。
   * 失败（网络错误/无权限）时静默返回 `undefined`，不抛出——表情反馈是
   * 增强体验而非核心链路，不应因表情 API 故障阻断主回复流程。
   */
  async addReaction(messageId: string, emojiType = "EYES"): Promise<string | undefined> {
    try {
      const client = this.getClient();
      const response = await client.im.messageReaction.create({
        data: { reaction_type: { emoji_type: emojiType } },
        path: { message_id: messageId },
      });
      if (response.code !== undefined && response.code !== 0) {
        this.logger.warn(
          `[feishu] 添加表情失败: messageId=${messageId} code=${response.code} msg=${response.msg}`,
        );
        return undefined;
      }
      return response.data?.reaction_id;
    } catch (error) {
      this.logger.warn(
        `[feishu] 添加表情异常: messageId=${messageId} ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  /**
   * 撤除消息表情回复（《任务卡》T28，对应 PrismV3 `remove_reaction`：
   * `DELETE /open-apis/im/v1/messages/:message_id/reactions/:reaction_id`）。
   * 用于 `bot/orchestrator/` 完成回复后撤掉 👀。同样失败静默吞掉，不抛出。
   */
  async removeReaction(messageId: string, reactionId: string): Promise<void> {
    try {
      const client = this.getClient();
      const response = await client.im.messageReaction.delete({
        path: { message_id: messageId, reaction_id: reactionId },
      });
      if (response.code !== undefined && response.code !== 0) {
        this.logger.warn(
          `[feishu] 撤除表情失败: messageId=${messageId} reactionId=${reactionId} code=${response.code}`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `[feishu] 撤除表情异常: messageId=${messageId} reactionId=${reactionId} ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private getClient(): Client {
    if (!this.client) {
      const appId = process.env.FEISHU_APP_ID;
      const appSecret = process.env.FEISHU_APP_SECRET;
      if (!appId || !appSecret) {
        throw new Error(
          "FeishuAdapter 发送消息需要 FEISHU_APP_ID/FEISHU_APP_SECRET" +
            "（《架构》§7 已登记，当前 .env 未配置，真实发送验证留 EXT2）",
        );
      }
      this.client = new Client({ appId, appSecret, domain: Domain.Feishu });
    }
    return this.client;
  }

  private async sendRaw(
    target: ImTarget,
    msgType: string,
    content: string,
  ): Promise<SendResult> {
    let receiveId: string;
    let receiveIdType: "open_id" | "chat_id";
    if (target.chatId) {
      receiveId = target.chatId;
      receiveIdType = "chat_id";
    } else if (target.imUserId) {
      receiveId = target.imUserId;
      receiveIdType = "open_id";
    } else {
      return { success: false, errorCode: "INVALID_TARGET" };
    }

    try {
      const client = this.getClient();
      const response = await client.im.message.create({
        data: { receive_id: receiveId, msg_type: msgType, content },
        params: { receive_id_type: receiveIdType },
      });
      if (response.code !== undefined && response.code !== 0) {
        return { success: false, errorCode: String(response.code) };
      }
      return { success: true, messageId: response.data?.message_id };
    } catch (error) {
      this.logger.error(
        `[feishu] 发送消息失败: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { success: false, errorCode: "SEND_FAILED" };
    }
  }
}
