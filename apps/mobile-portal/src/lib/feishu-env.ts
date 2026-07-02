/**
 * 飞书内嵌容器环境检测（《架构》§4.1：mobile-portal 同时承载"飞书内嵌 H5"与"独立域名可直接访问"
 * 两种环境，PRD §2.5 邀请码注册路径服务后者）。
 *
 * 判定优先级（从高到低），任一命中即停止判定：
 *   1. 开发/联调用 UA mock 覆盖参数 `?ua=feishu` / `?ua=browser`
 *      —— 仅用于本地开发与 Playwright 自动化走查，模拟真实飞书容器无法在当前开发环境触发的问题。
 *   2. 飞书 JSSDK 全局对象探测（`window.h5sdk` / `window.tt`）
 *      —— 仅做"脚本是否已加载"层面的存在性探测，不做签名鉴权握手；
 *      真实的 `config()` 鉴权（依赖 FEISHU_APP_ID/JSAPI ticket 等生产凭证，见
 *      `docs/00-总纲.md` §6 第2项）无法在当前开发环境验证，[待EXT2补充真实联调]。
 *   3. User-Agent 特征串匹配（飞书/Lark 客户端内置 WebView 通常携带 `Lark`/`Feishu` 标识）
 *      —— 同样标注 [待EXT2补充真实联调]：确切生产 UA 字符串需真机联调确认。
 *   4. 均未命中 → 判定为独立域名/普通浏览器环境。
 */

export type FeishuEnvSource = "mock-override" | "jssdk-global" | "user-agent" | "none";

export interface FeishuEnvResult {
  isFeishuEnv: boolean;
  source: FeishuEnvSource;
}

const FEISHU_UA_PATTERN = /Lark|Feishu/i;

function readMockOverride(search: string): boolean | null {
  const params = new URLSearchParams(search);
  const mock = params.get("ua");
  if (mock === "feishu") return true;
  if (mock === "browser") return false;
  return null;
}

function hasJssdkGlobal(win: Window): boolean {
  const w = win as unknown as { h5sdk?: unknown; tt?: unknown };
  return Boolean(w.h5sdk) || Boolean(w.tt);
}

export function resolveFeishuEnv(win: Window): FeishuEnvResult {
  const override = readMockOverride(win.location.search);
  if (override !== null) {
    return { isFeishuEnv: override, source: "mock-override" };
  }
  if (hasJssdkGlobal(win)) {
    return { isFeishuEnv: true, source: "jssdk-global" };
  }
  if (FEISHU_UA_PATTERN.test(win.navigator.userAgent)) {
    return { isFeishuEnv: true, source: "user-agent" };
  }
  return { isFeishuEnv: false, source: "none" };
}
