import "reflect-metadata";
import type { WechatGetUpdatesResult } from "./wechat-api.client";
import {
  decidePollOutcome,
  WECHAT_SESSION_PAUSE_MS,
  WECHAT_STALE_TOKEN_ERRCODE,
} from "./wechat-longpoll-policy";

describe("decidePollOutcome（W1 -14 冷却决策，mutation 自证核心断点）", () => {
  const now = new Date("2026-07-17T09:00:00.000Z");

  it("[正常] ok:true → kind='ok'（含长轮询正常超时的空结果）", () => {
    const result: WechatGetUpdatesResult = { ok: true, messages: [], nextCursor: "cursor-1" };
    expect(decidePollOutcome(result, now)).toEqual({ kind: "ok" });
  });

  it("[核心] errcode=-14 → kind='stale_token'，冷却截止时间=now+1小时（官方固定冷却值，非猜测）", () => {
    const result: WechatGetUpdatesResult = {
      ok: false,
      errcode: WECHAT_STALE_TOKEN_ERRCODE,
      errmsg: "session timeout",
      messages: [],
    };
    const decision = decidePollOutcome(result, now);
    expect(decision.kind).toBe("stale_token");
    if (decision.kind === "stale_token") {
      expect(decision.pausedUntil.getTime()).toBe(now.getTime() + WECHAT_SESSION_PAUSE_MS);
      expect(decision.pausedUntil.getTime() - now.getTime()).toBe(60 * 60 * 1000);
    }
  });

  it("[核心] -14 分支绝不返回任何'清空/作废 token'信号——决策类型里根本没有这个字段（红线：照官方冷却后用同一 token 重试）", () => {
    const result: WechatGetUpdatesResult = { ok: false, errcode: -14, messages: [] };
    const decision = decidePollOutcome(result, now);
    // 结构性断言：decision 只可能是三种 kind 之一，均不含任何"删除 token"字段。
    expect(Object.keys(decision).sort()).not.toContain("clearToken");
    expect(Object.keys(decision).sort()).not.toContain("forceRescan");
  });

  it("[边界] 其余非 -14 错误码（未知错误）→ kind='transient_error'（固定退避，不进入 1 小时冷却）", () => {
    const result: WechatGetUpdatesResult = { ok: false, errcode: -1, errmsg: "unknown", messages: [] };
    expect(decidePollOutcome(result, now)).toEqual({ kind: "transient_error" });
  });

  it("[边界] 网络错误/无 errcode 的失败 → kind='transient_error'", () => {
    const result: WechatGetUpdatesResult = { ok: false, messages: [] };
    expect(decidePollOutcome(result, now)).toEqual({ kind: "transient_error" });
  });
});
