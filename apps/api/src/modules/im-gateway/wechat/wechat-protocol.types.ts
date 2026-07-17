// 微信 ClawBot 协议线上类型 — 字段形状抄自腾讯官方仓库
// `Tencent/openclaw-weixin`（2026-07-17 抓取，见 `probes/w0-wechat/src/types.ts`
// 头部注释同一出处）与 W0 真机实测（`docs/26` §末尾"W0 真机实测硬约束"）。
//
// 本文件是**协议线上形状**，不是本模块内部使用的领域类型——`wechat-api.client.ts`
// 负责把这些 snake_case 线上字段转换成本模块其余文件使用的 camelCase 类型
// （`WechatQrcode`/`WechatQrcodeStatusResult`/`WechatInboundMessage`/...），避免
// 线上协议的字段命名风格泄露到 adapter/service/worker 层。

/** getUpdates / sendMessage 请求体里的自报身份，纯观测用，不参与鉴权（官方注释原话）。 */
export interface WechatBaseInfo {
  channel_version?: string;
  bot_agent?: string;
}

export interface WechatMessageTextItem {
  text?: string;
}

/** 本卡只消费文本消息（`type===1`）；图片/语音/文件/视频/工具调用类型原样保留在
 * `item_list` 里但不解析内容——不做多媒体处理不在 W1 骨架范围内。 */
export interface WechatMessageItem {
  type?: number;
  msg_id?: string;
  text_item?: WechatMessageTextItem;
}

/** proto: WeixinMessage — getUpdates 返回的单条消息。 */
export interface WechatWireMessage {
  from_user_id?: string;
  to_user_id?: string;
  create_time_ms?: number;
  session_id?: string;
  /** 群聊场景下出现；W0 实测确认 bot 进不了群，出现该字段视为异常场景，见
   * `wechat-longpoll-worker.service.ts` 防御性丢弃逻辑。 */
  group_id?: string;
  item_list?: WechatMessageItem[];
  /** 回复本条消息时必须原样带回的会话令牌，严格一次性（W0 实测）。 */
  context_token?: string;
}

export interface WechatGetUpdatesReq {
  get_updates_buf?: string;
  base_info?: WechatBaseInfo;
}

export interface WechatGetUpdatesResp {
  ret?: number;
  /** 已知取值：-14 = bot_token/会话过期（W0 真机实测确认，`errmsg:"session timeout"`）。 */
  errcode?: number;
  errmsg?: string;
  msgs?: WechatWireMessage[];
  get_updates_buf?: string;
}

export interface WechatSendMessageReq {
  msg?: {
    to_user_id?: string;
    context_token?: string;
    item_list?: WechatMessageItem[];
  };
  base_info?: WechatBaseInfo;
}

/**
 * ⚠️ 官方 `SendMessageResp` 类型根本没有"送达成功"字段——`ret`/`errcode`/
 * `errmsg` 只在服务端**明确拒绝**时出现（W0 真机实测：bot_token 失效时
 * `{"errcode":-14,"errmsg":"session timeout"}`）。当 `context_token` 已失效/
 * 已被消费/伪造时，服务端返回的是**完全相同的** `HTTP 200 {}` 空 body——
 * 这个响应形状在"真送达"和"假成功静默丢弃"两种情况下**完全一样**（用户
 * 2026-07-17 真机反证：连续 5 次 sendText 全部 200 空 body，实际只送达 1 条）。
 * 见 `wechat-api.client.ts` `classifySendOutcome()` 与其调用点的强制性警告注释。
 */
export interface WechatSendMessageResp {
  ret?: number;
  errcode?: number;
  errmsg?: string;
}

export interface WechatGetBotQrcodeResp {
  qrcode: string;
  qrcode_img_content: string;
}

/** 官方客户端源码里出现过的全部二维码登录状态字面量（`login-qr.ts StatusResponse.status`）。 */
export type WechatQrStatusWire =
  | "wait"
  | "scaned"
  | "confirmed"
  | "expired"
  | "scaned_but_redirect"
  | "need_verifycode"
  | "verify_code_blocked"
  | "binded_redirect";

export interface WechatGetQrcodeStatusResp {
  status: WechatQrStatusWire;
  bot_token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  /** 扫码人的用户 ID——"扫码即绑定"锚点字段，W0 实测三次扫码完全一致。 */
  ilink_user_id?: string;
  redirect_host?: string;
}
