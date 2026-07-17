// 微信 ClawBot 协议层 HTTP 客户端 — **服务端自实现协议，不装 openclaw CLI**
// （用户拍板原话，docs/27 §2.-1："回到服务器啊，我们未必一定要走openclaw嘛，
// 伪装成openclaw不就好了，他们不需要在电脑装任何东西，和他们电脑无关"）。
//
// 直接封装协议层 HTTP 调用（`https://ilinkai.weixin.qq.com`），不绑定任何第三方
// CLI/SDK 包（用户令："未必真用 openclaw，能用就行"，docs/27 §1 末尾）。请求头
// 组装照抄官方源码 `buildHeaders`/`buildCommonHeaders`/`randomWechatUin()`，已在
// `probes/w0-wechat/src/http-client.ts` 真机验证可用（W0 探针，2026-07-17 跑通
// `get_bot_qrcode`→扫码→`get_qrcode_status`→拿到 `bot_token`，65~89 秒）。
//
// 🔴 硬约束（W0 真机实测，设计不得违反，详见 docs/26 §末尾"W0 真机实测硬约束"）：
//   1. `sendMessage` 的 HTTP 200 响应**不能当送达凭据**——官方 `SendMessageResp`
//      类型根本没有"送达成功"字段；`context_token` 已失效/被消费/伪造时服务端
//      返回的是**与真送达完全相同**的 `200 {}` 空 body（用户 2026-07-17 真机
//      反证：连续 5 次调用全部 200，实际只送达 1 条）。本文件的 `sendMessage()`
//      因此把结果分类为 `server_rejected`/`network_error_or_timeout`/
//      `accepted_no_error_signal` 三类，**后者必须原样标注"不代表真的送达"**，
//      调用方（未来 W2/W3）不得把它当"发送成功"处理、不得据此做"失败重试"
//      （若响应永远 200，重试逻辑根本不会触发，但消息可能仍未送达）。
//   2. 无有效 `context_token` 时 `sendmessage` 一律 `errcode:-14`——严格被动
//      响应模型，不支持主动推送。
//   3. `context_token` 严格一次性：一条入站消息最多回一条，超发被静默丢弃且
//      不报错（协议层无法检测，业务层必须自己保证不重复消费同一个 token）。
//   4. `getUpdates`/`getQrcodeStatus` 是长轮询（服务端 hold 最长 35 秒）：客户端
//      超时是**正常控制流**（服务端 hold 期间没有新数据），不是错误；其余端点
//      （`sendMessage`/`getBotQrcode`）客户端超时代表"没拿到服务端任何回应"，
//      绝不能当成功处理。
import { Injectable, Logger } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { redactWechatSecretForLog } from "./wechat-log-redact";
import type {
  WechatGetBotQrcodeResp,
  WechatGetQrcodeStatusResp,
  WechatGetUpdatesResp,
  WechatMessageItem,
  WechatQrStatusWire,
  WechatSendMessageResp,
  WechatWireMessage,
} from "./wechat-protocol.types";

// ---------------------------------------------------------------------------
// 协议常量（有出处，逐条见 probes/w0-wechat/src/config.ts 同一来源）
// ---------------------------------------------------------------------------

const ENDPOINTS = {
  getBotQrcode: "ilink/bot/get_bot_qrcode",
  getQrcodeStatus: "ilink/bot/get_qrcode_status",
  getUpdates: "ilink/bot/getupdates",
  sendMessage: "ilink/bot/sendmessage",
} as const;

/** 官方客户端对长轮询设置的客户端超时（`getUpdates`/`get_qrcode_status`），
 * 服务端最长 hold 时长约定的对应值（W0 docs/16 称 35 秒，探针已复核）。 */
export const DEFAULT_LONG_POLL_TIMEOUT_MS = 35_000;
/** 非长轮询端点（`sendMessage`/`getBotQrcode`）客户端超时。 */
export const DEFAULT_API_TIMEOUT_MS = 15_000;

const DEFAULT_QR_BOT_TYPE = "3"; // 抄自官方 login-qr.ts DEFAULT_ILINK_BOT_TYPE
const ILINK_APP_ID = "bot"; // 抄自 @tencent-weixin/openclaw-weixin 已发布 package.json 的 ilink_appid 字段
/** 伪装成的官方客户端版本号（npm registry 2026-07-17 查得的已发布版本），
 * 仅用于计算 `iLink-App-ClientVersion` header，与本项目自身版本无关。 */
const IMPERSONATED_CLIENT_VERSION = "2.4.6";

/** 抄自官方源码 `buildClientVersion()`：((major&0xff)<<16)|((minor&0xff)<<8)|(patch&0xff)。 */
function buildClientVersionUint32(version: string): number {
  const parts = version.split(".").map((p) => Number.parseInt(p, 10));
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  const patch = parts[2] ?? 0;
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff);
}
const ILINK_APP_CLIENT_VERSION = buildClientVersionUint32(IMPERSONATED_CLIENT_VERSION);

/** X-WECHAT-UIN：随机 uint32 → 十进制字符串 → base64，抄自官方 `randomWechatUin()`。
 * 官方客户端每次请求都重新生成——不是稳定设备指纹。 */
function randomWechatUin(): string {
  const uint32 = randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), "utf8").toString("base64");
}

// ---------------------------------------------------------------------------
// 领域类型（camelCase，供 service/worker/adapter 消费，不泄露线上 snake_case 形状）
// ---------------------------------------------------------------------------

export interface WechatQrcode {
  qrcode: string;
  qrcodeImgContent: string;
}

export type WechatQrStatus = WechatQrStatusWire;

export interface WechatQrcodeStatusResult {
  status: WechatQrStatus;
  botToken?: string;
  ilinkBotId?: string;
  ilinkUserId?: string;
  /** IDC 重定向时服务端返回的新 baseUrl；调用方（`wechat-binding.service.ts`）
   * 应记住并用于后续同一登录会话的轮询调用。 */
  baseUrl?: string;
  redirectHost?: string;
}

export interface WechatInboundMessage {
  fromUserId?: string;
  toUserId?: string;
  createTimeMs?: number;
  sessionId?: string;
  /** 群聊场景下出现；W0 实测确认 bot 进不了群，非空即视为异常场景。 */
  groupId?: string;
  contextToken?: string;
  /** 首个 `text_item` 提取出的纯文本；非文本消息（图片/语音/文件/视频）为 undefined。 */
  text?: string;
  /** 首个消息项的 `msg_id`，供去重键使用；协议未保证一定存在。 */
  messageId?: string;
}

export interface WechatGetUpdatesResult {
  /** `false` 仅表示"本次调用未拿到可信响应"（网络错误/非长轮询超时）；长轮询
   * 客户端超时视为正常空结果，`ok` 仍为 `true`。 */
  ok: boolean;
  errcode?: number;
  errmsg?: string;
  messages: WechatInboundMessage[];
  /** 服务端返回的新游标；`ok=false` 时为 `undefined`，调用方应保留旧游标不推进。 */
  nextCursor?: string;
}

/**
 * `sendMessage` 结果分类——取代"没报错就当成功"的隐式假设（见文件头"硬约束1"）。
 * `accepted_no_error_signal` **不是**"发送成功"的同义词，只是"服务端没有明确
 * 拒绝"，调用方必须原样保留这层不确定性，不得转换成布尔 `success:true`。
 */
export type WechatSendOutcome =
  | { kind: "server_rejected"; errcode?: number; errmsg?: string }
  | { kind: "network_error_or_timeout" }
  | { kind: "accepted_no_error_signal" };

// ---------------------------------------------------------------------------
// 内部 HTTP 调用结果
// ---------------------------------------------------------------------------

interface ApiCallResult<T> {
  ok: boolean;
  httpStatus: number;
  data?: T;
  timedOut: boolean;
}

function toInboundMessage(wire: WechatWireMessage): WechatInboundMessage {
  const firstTextItem = (wire.item_list ?? []).find(
    (item: WechatMessageItem) => item.type === 1 && item.text_item?.text !== undefined,
  );
  const firstItem = (wire.item_list ?? [])[0];
  return {
    fromUserId: wire.from_user_id,
    toUserId: wire.to_user_id,
    createTimeMs: wire.create_time_ms,
    sessionId: wire.session_id,
    groupId: wire.group_id,
    contextToken: wire.context_token,
    text: firstTextItem?.text_item?.text,
    messageId: firstItem?.msg_id,
  };
}

function classifySendOutcome(res: ApiCallResult<WechatSendMessageResp>): WechatSendOutcome {
  if (res.timedOut || !res.ok) {
    return { kind: "network_error_or_timeout" };
  }
  const ret = res.data?.ret;
  const errcode = res.data?.errcode;
  const errmsg = res.data?.errmsg;
  const rejected =
    (ret !== undefined && ret !== 0) ||
    errcode !== undefined ||
    (errmsg !== undefined && errmsg !== "");
  if (rejected) {
    return { kind: "server_rejected", errcode, errmsg };
  }
  return { kind: "accepted_no_error_signal" };
}

@Injectable()
export class WechatApiClient {
  private readonly logger = new Logger(WechatApiClient.name);

  async getBotQrcode(params: { baseUrl: URL; botType?: string; timeoutMs?: number }): Promise<WechatQrcode> {
    const botType = params.botType ?? DEFAULT_QR_BOT_TYPE;
    const res = await this.postJson<WechatGetBotQrcodeResp>({
      baseUrl: params.baseUrl,
      path: `${ENDPOINTS.getBotQrcode}?bot_type=${encodeURIComponent(botType)}`,
      body: { local_token_list: [] },
      timeoutMs: params.timeoutMs ?? DEFAULT_API_TIMEOUT_MS,
      longPoll: false,
    });
    if (!res.ok || !res.data?.qrcode || !res.data.qrcode_img_content) {
      throw new Error(
        "get_bot_qrcode 未返回有效二维码（网络错误或协议响应缺字段），见日志排查",
      );
    }
    return { qrcode: res.data.qrcode, qrcodeImgContent: res.data.qrcode_img_content };
  }

  async getQrcodeStatus(params: {
    baseUrl: URL;
    qrcode: string;
    verifyCode?: string;
    timeoutMs?: number;
  }): Promise<WechatQrcodeStatusResult> {
    let path = `${ENDPOINTS.getQrcodeStatus}?qrcode=${encodeURIComponent(params.qrcode)}`;
    if (params.verifyCode) {
      path += `&verify_code=${encodeURIComponent(params.verifyCode)}`;
    }
    const res = await this.getJson<WechatGetQrcodeStatusResp>({
      baseUrl: params.baseUrl,
      path,
      timeoutMs: params.timeoutMs ?? DEFAULT_LONG_POLL_TIMEOUT_MS,
      longPoll: true,
    });
    if (res.timedOut || !res.data) {
      // 长轮询客户端超时 = 服务端 hold 期间没有新状态，视为仍在等待（与官方
      // 客户端处理方式一致），不是错误。
      return { status: "wait" };
    }
    return {
      status: res.data.status,
      botToken: res.data.bot_token,
      ilinkBotId: res.data.ilink_bot_id,
      ilinkUserId: res.data.ilink_user_id,
      baseUrl: res.data.baseurl,
      redirectHost: res.data.redirect_host,
    };
  }

  async getUpdates(params: {
    baseUrl: URL;
    botToken: string;
    cursor: string;
    timeoutMs?: number;
  }): Promise<WechatGetUpdatesResult> {
    const res = await this.postJson<WechatGetUpdatesResp>({
      baseUrl: params.baseUrl,
      path: ENDPOINTS.getUpdates,
      body: { get_updates_buf: params.cursor, base_info: this.baseInfo() },
      token: params.botToken,
      timeoutMs: params.timeoutMs ?? DEFAULT_LONG_POLL_TIMEOUT_MS,
      longPoll: true,
    });
    if (res.timedOut) {
      // 长轮询正常收尾：服务端 hold 期间无新消息，游标不变，官方保活姿势=
      // 零延迟立即发下一次（本文件不负责调度下一次调用，由 worker 负责）。
      return { ok: true, messages: [], nextCursor: params.cursor };
    }
    if (!res.ok || !res.data) {
      return { ok: false, messages: [] };
    }
    if (res.data.errcode !== undefined) {
      return { ok: false, errcode: res.data.errcode, errmsg: res.data.errmsg, messages: [] };
    }
    const messages = (res.data.msgs ?? []).map(toInboundMessage);
    return { ok: true, messages, nextCursor: res.data.get_updates_buf ?? params.cursor };
  }

  /**
   * ⚠️ 见文件头"硬约束1"：返回值**不能**当送达凭据，调用方必须用
   * `WechatSendOutcome.kind` 分类结果，不得把"没抛异常"直接当发送成功。
   */
  async sendMessage(params: {
    baseUrl: URL;
    botToken: string;
    toUserId: string;
    contextToken: string;
    text: string;
    timeoutMs?: number;
  }): Promise<WechatSendOutcome> {
    const res = await this.postJson<WechatSendMessageResp>({
      baseUrl: params.baseUrl,
      path: ENDPOINTS.sendMessage,
      body: {
        msg: {
          to_user_id: params.toUserId,
          context_token: params.contextToken,
          item_list: [{ type: 1, text_item: { text: params.text } }],
        },
        base_info: this.baseInfo(),
      },
      token: params.botToken,
      timeoutMs: params.timeoutMs ?? DEFAULT_API_TIMEOUT_MS,
      longPoll: false,
    });
    return classifySendOutcome(res);
  }

  private baseInfo(): { channel_version: string; bot_agent: string } {
    return { channel_version: IMPERSONATED_CLIENT_VERSION, bot_agent: "OpenClaw" };
  }

  private buildCommonHeaders(): Record<string, string> {
    return {
      "iLink-App-Id": ILINK_APP_ID,
      "iLink-App-ClientVersion": String(ILINK_APP_CLIENT_VERSION),
    };
  }

  private buildPostHeaders(token: string | undefined): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      AuthorizationType: "ilink_bot_token",
      "X-WECHAT-UIN": randomWechatUin(),
      ...this.buildCommonHeaders(),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  private resolveUrl(baseUrl: URL, path: string): string {
    const base = baseUrl.toString().endsWith("/") ? baseUrl.toString() : `${baseUrl.toString()}/`;
    return new URL(path, base).toString();
  }

  /** GET 只用 common headers（官方源码 `apiGetFetch` 的非对称设计，`get_qrcode_status`
   * 唯一 GET 端点，不带 `Authorization`/`X-WECHAT-UIN`/`Content-Type`）。 */
  private async getJson<T>(params: {
    baseUrl: URL;
    path: string;
    timeoutMs: number;
    longPoll: boolean;
  }): Promise<ApiCallResult<T>> {
    return this.doFetch<T>({
      method: "GET",
      url: this.resolveUrl(params.baseUrl, params.path),
      headers: this.buildCommonHeaders(),
      timeoutMs: params.timeoutMs,
      longPoll: params.longPoll,
    });
  }

  private async postJson<T>(params: {
    baseUrl: URL;
    path: string;
    body: unknown;
    token?: string;
    timeoutMs: number;
    longPoll: boolean;
  }): Promise<ApiCallResult<T>> {
    return this.doFetch<T>({
      method: "POST",
      url: this.resolveUrl(params.baseUrl, params.path),
      headers: this.buildPostHeaders(params.token),
      body: JSON.stringify(params.body),
      timeoutMs: params.timeoutMs,
      longPoll: params.longPoll,
    });
  }

  private async doFetch<T>(params: {
    method: "GET" | "POST";
    url: string;
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
    /**
     * `longPoll:true`（仅 `getUpdates`/`getQrcodeStatus`）：客户端超时 = 服务端
     * hold 期间无新数据 = 正常控制流，返回 `{ok:true, timedOut:true}`。
     * `longPoll:false`（`sendMessage`/`getBotQrcode`）：客户端超时 = 没拿到服务端
     * 任何回应，返回 `{ok:false, timedOut:true}`，绝不能当成功（见文件头"硬约束4"）。
     */
    longPoll: boolean;
  }): Promise<ApiCallResult<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs);
    try {
      const response = await fetch(params.url, {
        method: params.method,
        headers: params.headers,
        body: params.body,
        signal: controller.signal,
      });
      const rawText = await response.text();
      let data: T | undefined;
      try {
        data = rawText ? (JSON.parse(rawText) as T) : undefined;
      } catch {
        data = undefined;
      }
      return { ok: response.ok, httpStatus: response.status, data, timedOut: false };
    } catch (error) {
      // Node 内置 fetch（undici）abort 时抛出的是 `DOMException`，不是 `Error`
      // 的实例（WHATWG 规范如此，`instanceof Error` 恒为 false）——用鸭子类型
      // 判断 `name` 字段而非 `instanceof Error`，否则超时会被误判为"网络异常"
      // 落进日志分支，而不是本函数期望的"客户端超时"分支。
      const isAbort =
        typeof error === "object" &&
        error !== null &&
        "name" in error &&
        (error as { name?: unknown }).name === "AbortError";
      if (isAbort && params.longPoll) {
        return { ok: true, httpStatus: 0, timedOut: true };
      }
      if (isAbort) {
        this.logger.warn(
          `[wechat] ${params.method} ${redactWechatSecretForLog(params.headers.Authorization)} 客户端超时（${params.timeoutMs}ms），非长轮询端点，按未确认/失败处理`,
        );
        return { ok: false, httpStatus: 0, timedOut: true };
      }
      this.logger.error(
        `[wechat] ${params.method} 请求失败: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { ok: false, httpStatus: 0, timedOut: false };
    } finally {
      clearTimeout(timer);
    }
  }
}
