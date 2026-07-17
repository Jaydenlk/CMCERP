// 纯决策函数 — `getUpdates` 一次调用结果 → 下一步该做什么，不依赖 DB/网络/
// 定时器，供 `wechat-longpoll-worker.service.ts` 调用与单测直接验证（mutation
// 自证的核心断点：掏空 -14 判断 → 冷却测试变红）。
import type { WechatGetUpdatesResult } from "./wechat-api.client";

/** `getupdates`/`sendmessage` 观察到的 bot_token/会话失效错误码
 * （W0 真机实测：`{"errcode":-14,"errmsg":"session timeout"}`）。 */
export const WECHAT_STALE_TOKEN_ERRCODE = -14;

/**
 * 官方客户端固定冷却值（`probes/w0-wechat/src/config.ts`
 * `OFFICIAL_SESSION_PAUSE_MS`，对 `Tencent/openclaw-weixin` 官方源码
 * `session-guard.ts` 的静态审查所得）。任务书原文强调"那只是客户端保守
 * 选择，非服务端协商"——本卡沿用同一保守值，因为官方源码里找不到任何
 * "刷新 token"/"重新登录"调用，-14 后唯一观察到的官方行为就是"冷却后用
 * 同一 token 直接重试"，没有更精确的服务端协商值可用。
 */
export const WECHAT_SESSION_PAUSE_MS = 60 * 60 * 1000;

/** 非 -14 的其余错误（网络错误/HTTP 非 2xx/协议解析失败）的固定退避，量级
 * 对齐官方源码 `OFFICIAL_RETRY_DELAY_MS`（2 秒），供 worker 在下一次
 * `getUpdates` 前短暂等待，避免故障期间空转打满 CPU/日志。 */
export const WECHAT_TRANSIENT_ERROR_BACKOFF_MS = 2_000;

export type WechatPollDecision =
  | { kind: "ok" }
  | { kind: "stale_token"; pausedUntil: Date }
  | { kind: "transient_error" };

/**
 * ⚠️ -14 处理红线（任务书原文）："照官方=冷却后用同一 token 重试，别删 token
 * 逼用户重扫"——本函数只产出"该冷却到什么时候"这一个决策，绝不返回任何
 * "清空/作废 token"的信号，调用方（worker）据此设计也不得在 -14 分支删除
 * `botTokenCiphertext`。
 */
export function decidePollOutcome(
  result: WechatGetUpdatesResult,
  now: Date = new Date(),
): WechatPollDecision {
  if (result.ok) {
    return { kind: "ok" };
  }
  if (result.errcode === WECHAT_STALE_TOKEN_ERRCODE) {
    return { kind: "stale_token", pausedUntil: new Date(now.getTime() + WECHAT_SESSION_PAUSE_MS) };
  }
  return { kind: "transient_error" };
}
