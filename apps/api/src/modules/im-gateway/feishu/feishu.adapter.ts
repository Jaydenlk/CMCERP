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
 *
 * `token` 声明为可选：官方文档示例（v2.0 事件结构）确实固定携带该字段，
 * 但官方文档同时明确长连接模式下"只在建连时进行鉴权，后续事件推送均为
 * 明文数据"——即长连接来源事件不保证/不依赖该字段做应用层校验（校验边界
 * 在 WSClient 建连握手，见本文件"关键决定"引用）。收窄为必填会让本类型
 * 无法同时描述 webhook 与长连接两种来源，故放宽为可选，由 `verifyAndDecode`
 * 按来源分别决定其校验语义。
 */
export interface FeishuEventHeader {
  eventId: string;
  token?: string;
  eventType: string;
  createTime?: string;
  tenantKey?: string;
  appId?: string;
}

/**
 * 解码（必要时先解密）后的飞书事件信封；`event` 字段结构随 `header.eventType` 而不同。
 *
 * `source` 标记该信封解码自哪种传输形状（详见「关键决定」引用的 SDK 源码/
 * 官方文档出处）：
 * - `"webhook"`：body 含 `encrypt` 字段（webhook 加密推送信封）。此路径的
 *   信任边界是"能正确解密 + token 比对通过"，两者缺一律拒——危险区不变量
 *   在此路径上与原实现完全一致，未削弱。
 * - `"long_connection"`：body 为不含 `encrypt` 的明文 `{schema:"2.0", header, event}`
 *   （长连接 `WSClient` 投递的真实形状）。此路径的信任边界是"事件到达
 *   `FeishuLongConnectionDispatcher.invoke()` 这一事实本身"——因为该方法
 *   只被 `WSClient` 在用 `FEISHU_APP_ID`/`FEISHU_APP_SECRET` 完成建连握手后
 *   的已认证 WebSocket 连接上调用（本项目未挂载任何 Feishu webhook HTTP
 *   路由，`handleRawEvent` 无法从其他入口触达，见「关键决定」）。若
 *   `header.token` 恰好存在且 `FEISHU_VERIFICATION_TOKEN` 已配置，仍按
 *   常量时间比较校验（纵深防御，不作为唯一信任依据）；`token` 缺失不因
 *   此单独判为校验失败。
 */
export interface FeishuEventEnvelope {
  header: FeishuEventHeader;
  event: unknown;
  source: "webhook" | "long_connection";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 解码飞书推送的原始事件 body（webhook 与长连接两种来源共用一套解码，
 * 用 `encrypt` 字段是否存在区分——真实形状证据见本文件「关键决定」）：
 * - 若 body 含 `encrypt` 字段（字符串密文）：webhook 加密推送信封，用
 *   `AESCipher`（`@larksuiteoapi/node-sdk` 导出，算法见「关键决定」引用的
 *   官方文档：AES-256-CBC，key = sha256(encryptKey)，iv = 密文 base64
 *   解码后的前 16 字节）解密后再 `JSON.parse`；缺 `FEISHU_ENCRYPT_KEY` 或
 *   解密/解析失败一律拒绝。解码结果 `source = "webhook"`。
 * - 否则要求 body 本身即 schema 2.0 明文结构 `{ schema: "2.0", header, event }`
 *   ——这是长连接 `WSClient` 投递给 `dispatcher.invoke()` 的真实形状（SDK
 *   `DataCache.mergeData()` 把分片重组、`JSON.parse` 后原样返回，未经
 *   `RequestHandle.parse()`/`checkIsEventValidated()`，也不含 `encrypt`
 *   字段；`@larksuiteoapi/node-sdk` 官方 README 明确"长连接模式...只在
 *   建连时进行鉴权，后续事件推送均为明文数据"）。解码结果
 *   `source = "long_connection"`。
 * - 任一步骤失败（非法结构/解密失败/JSON 格式错误）一律返回 `null`，
 *   由调用方（`verifySignature`/`FeishuEventSubscriber`）按校验失败处理。
 *
 * 本函数不做 Verification Token 比对（仅负责"拿到可信前需要的明文结构"），
 * Token 比对固定收口在 `FeishuAdapter.verifyAndDecode()` 一处，且按
 * `source` 区分校验语义（危险区不变量，见《架构》§5 与本文件下方"关键决定"）。
 */
export function decodeFeishuEventEnvelope(
  rawRequest: unknown,
): FeishuEventEnvelope | null {
  if (!isRecord(rawRequest)) {
    return null;
  }

  let plain: Record<string, unknown>;
  let source: "webhook" | "long_connection";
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
    source = "webhook";
  } else {
    plain = rawRequest;
    source = "long_connection";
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
    typeof eventType !== "string" ||
    (token !== undefined && typeof token !== "string")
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
    source,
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
   * 校验规则按 `source` 分流（T08FIX：真实联调实证长连接事件是不含
   * `encrypt` 的明文 v2 信封，原实现对两种来源用同一套"必须携带 token 且
   * 与 FEISHU_VERIFICATION_TOKEN 相等"的规则，导致真实长连接事件被误判为
   * 非法结构而 403——`header.token` 类型收窄为可选后原规则会把长连接事件
   * 全部拒绝；详见任务交付报告"关键决定"引用来源与安全论证）：
   *
   * 1. `source === "webhook"`（body 含 `encrypt`）：危险区规则不变——
   *    `FEISHU_ENCRYPT_KEY` 缺失/解密失败 → 拒绝；解码后 `header.token`
   *    必须与 `FEISHU_VERIFICATION_TOKEN` 完全一致（常量时间比较，避免
   *    时序旁路），缺失/不符一律拒绝。当前代码库未挂载任何 Feishu webhook
   *    HTTP 路由（架构已拍板改用长连接），此分支为前瞻兼容保留。
   * 2. `source === "long_connection"`（body 为不含 `encrypt` 的明文
   *    schema 2.0）：信任边界改为"事件到达本方法这一事实本身"——
   *    `handleRawEvent()`/`verifyAndDecode()` 在生产环境只能经
   *    `FeishuLongConnectionDispatcher.invoke()` 触达，而该方法只被
   *    `WSClient` 在用 `FEISHU_APP_ID`/`FEISHU_APP_SECRET` 完成建连握手后
   *    的已认证 WebSocket 连接上调用；本项目没有任何 HTTP 入口能把伪造
   *    数据灌入这条路径（危险区不变量因此并未被削弱，只是校验点从"逐事件
   *    比对静态 token"上移到"连接建立时的应用凭证握手"，与
   *    `@larksuiteoapi/node-sdk` 官方设计——WS 场景固定以 `needCheck:false`
   *    调用、其自带签名校验对长连接完全不生效——完全一致）。若
   *    `header.token` 恰好存在且 `FEISHU_VERIFICATION_TOKEN` 已配置，仍
   *    额外做一次常量时间比较作纵深防御（不一致则拒绝）；`token` 缺失本身
   *    不单独判为拒绝，因为长连接协议不保证/不要求该字段用于应用层校验。
   * 3. `FEISHU_VERIFICATION_TOKEN` 未配置（无真实凭证的本地/测试环境）时，
   *    两种 source 均按 fail-closed 策略一律拒绝——不得因缺失凭证而放行
   *    未校验事件（危险区不变量不因 source 分流而放松此前提）。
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

    if (envelope.source === "webhook") {
      // webhook 危险区规则不变：token 必须存在且与配置值完全一致。
      if (
        typeof envelope.header.token !== "string" ||
        !timingSafeEqualStrings(envelope.header.token, verificationToken)
      ) {
        return null;
      }
      return envelope;
    }

    // source === "long_connection"：信任边界是"已通过 WSClient 建连握手的
    // 连接投递此事件"这一事实；token 存在时仍做纵深防御比对，不存在不拒绝。
    if (
      envelope.header.token !== undefined &&
      !timingSafeEqualStrings(envelope.header.token, verificationToken)
    ) {
      return null;
    }
    return envelope;
  }

  /**
   * 添加消息表情回复（《任务卡》T28 参照用户确认跑通的 PrismV3
   * `im_feishu.py` `add_reaction`：飞书 `POST /open-apis/im/v1/messages/
   * :message_id/reactions`，SDK 暴露为 `client.im.messageReaction.create`，
   * 与 `sendRaw()` 用同一个已鉴权 `Client` 实例，不额外发明 HTTP 封装）。
   * 用于 `bot/orchestrator/` 收到消息后立即回一个"处理中"表情。
   * 失败（网络错误/无权限）时静默返回 `undefined`，不抛出——表情反馈是
   * 增强体验而非核心链路，不应因表情 API 故障阻断主回复流程。
   *
   * 默认值（《任务卡》T47 交付物②修复）：原默认 `"EYES"` 在 2026-07-09
   * 真机 demo 实测返回 code 231001"reaction type is invalid"——查官方
   * 《表情文案说明》（https://open.feishu.cn/document/server-docs/im-v1/
   * message-reaction/emojis-introduce）确认表格里根本没有 `EYES` 这个
   * emoji_type；改用文档确认存在且已被真实飞书 API 实测 `code=0` 的
   * `"OneSecond"`（语义"稍等"）。调用方（`orchestrator.service.ts`）
   * 始终显式传参，此处默认值只兜底未来其他调用方遗漏传参的情况。
   */
  async addReaction(messageId: string, emojiType = "OneSecond"): Promise<string | undefined> {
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
   * 用于 `bot/orchestrator/` 完成回复后撤掉"处理中"表情。同样失败静默吞掉，不抛出。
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
