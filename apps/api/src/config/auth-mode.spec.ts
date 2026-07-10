// `auth-mode.spec.ts` — docs/11 §4.3 三态开关的纯函数测试。
// 覆盖 `resolveAuthMode`（合法值/非法值/默认值）、`assertAuthMode`
// （生产+mock 抛错的红线断言）、`isDevLoginEnabled`（仅 jwt-passthrough 为真）。
// 全部函数接受可注入的 `env` 参数（非直接读 `process.env`），测试无需
// 修改/恢复全局 `process.env`，天然无跨用例污染风险。
import {
  AUTH_MODES,
  DEFAULT_AUTH_MODE,
  assertAuthMode,
  isDevLoginEnabled,
  resolveAuthMode,
} from "./auth-mode";

describe("resolveAuthMode（AUTH_MODE 三态解析）", () => {
  it("[正常] 未设置 AUTH_MODE 时返回默认值 mock", () => {
    expect(resolveAuthMode({})).toBe("mock");
    expect(resolveAuthMode({})).toBe(DEFAULT_AUTH_MODE);
  });

  it("[正常] 三个合法值原样返回", () => {
    for (const mode of AUTH_MODES) {
      expect(resolveAuthMode({ AUTH_MODE: mode })).toBe(mode);
    }
  });

  it("[正常] 值前后空白被 trim 后仍能正确解析", () => {
    expect(resolveAuthMode({ AUTH_MODE: "  jwt-passthrough  " })).toBe(
      "jwt-passthrough",
    );
  });

  it("[异常] 非法取值（含拼写错误）抛错，不静默退回默认值", () => {
    expect(() => resolveAuthMode({ AUTH_MODE: "jwt-passthough" })).toThrow(
      /AUTH_MODE 取值非法/,
    );
    expect(() => resolveAuthMode({ AUTH_MODE: "production" })).toThrow(
      /AUTH_MODE 取值非法/,
    );
  });

  it("[异常] 空字符串视同未设置，返回默认值（非抛错）", () => {
    expect(resolveAuthMode({ AUTH_MODE: "" })).toBe("mock");
    expect(resolveAuthMode({ AUTH_MODE: "   " })).toBe("mock");
  });
});

describe("assertAuthMode（生产环境 fail-fast 红线）", () => {
  it("[红线] NODE_ENV=production 且 AUTH_MODE=mock 时抛错拒绝启动", () => {
    expect(() =>
      assertAuthMode({ NODE_ENV: "production", AUTH_MODE: "mock" }),
    ).toThrow(/生产\/公测环境只允许 AUTH_MODE=feishu-oauth/);
  });

  it("[红线] NODE_ENV=production 且未设置 AUTH_MODE（默认落到 mock）同样抛错", () => {
    expect(() => assertAuthMode({ NODE_ENV: "production" })).toThrow(
      /生产\/公测环境只允许 AUTH_MODE=feishu-oauth/,
    );
  });

  it("[红线] NODE_ENV=production 且 AUTH_MODE=jwt-passthrough 时抛错拒绝启动（AUDIT-WIRE-A.md §2.4 R4 返修：此前误判为放行，是假绿灯——jwt-passthrough 的 dev-login 是零密码校验假登录机制，绝不能进生产）", () => {
    expect(() =>
      assertAuthMode({ NODE_ENV: "production", AUTH_MODE: "jwt-passthrough" }),
    ).toThrow(/生产\/公测环境只允许 AUTH_MODE=feishu-oauth/);
  });

  it("[正常] NODE_ENV=production 且 AUTH_MODE=feishu-oauth 放行", () => {
    expect(
      assertAuthMode({ NODE_ENV: "production", AUTH_MODE: "feishu-oauth" }),
    ).toBe("feishu-oauth");
  });

  it("[正常] 非 production 环境（development/未设置）下 AUTH_MODE=mock 放行", () => {
    expect(assertAuthMode({ NODE_ENV: "development", AUTH_MODE: "mock" })).toBe(
      "mock",
    );
    expect(assertAuthMode({ AUTH_MODE: "mock" })).toBe("mock");
  });

  it("[异常] 非法 AUTH_MODE 值经 assertAuthMode 同样抛错（配置拼写错误兜底）", () => {
    expect(() =>
      assertAuthMode({ NODE_ENV: "production", AUTH_MODE: "not-a-real-mode" }),
    ).toThrow(/AUTH_MODE 取值非法/);
  });
});

describe("isDevLoginEnabled（dev-login 端点双保险：NODE_ENV!==production 且 AUTH_MODE=jwt-passthrough）", () => {
  it("[正常] 非 production 环境 + AUTH_MODE=jwt-passthrough 时返回 true", () => {
    expect(isDevLoginEnabled({ AUTH_MODE: "jwt-passthrough" })).toBe(true);
    expect(
      isDevLoginEnabled({ NODE_ENV: "development", AUTH_MODE: "jwt-passthrough" }),
    ).toBe(true);
  });

  it("[红线] AUTH_MODE=mock 时返回 false（dev-login 不得在 mock 模式响应）", () => {
    expect(isDevLoginEnabled({ AUTH_MODE: "mock" })).toBe(false);
  });

  it("[红线] AUTH_MODE=feishu-oauth（生产终态）时返回 false", () => {
    expect(isDevLoginEnabled({ AUTH_MODE: "feishu-oauth" })).toBe(false);
  });

  it("[正常] 未设置 AUTH_MODE（默认 mock）时返回 false", () => {
    expect(isDevLoginEnabled({})).toBe(false);
  });

  it("[红线] NODE_ENV=production 且 AUTH_MODE=jwt-passthrough 时返回 false（AUDIT-WIRE-A.md §2.4 R4 核心返修：此前测试集完全空白覆盖此组合，实测曾真实允许 dev-login 在生产签发任意身份 JWT）", () => {
    expect(
      isDevLoginEnabled({ NODE_ENV: "production", AUTH_MODE: "jwt-passthrough" }),
    ).toBe(false);
  });

  it("[红线] NODE_ENV=production 时无论 AUTH_MODE 取何值均返回 false（双保险第二层不依赖 AUTH_MODE 单独判定）", () => {
    expect(isDevLoginEnabled({ NODE_ENV: "production", AUTH_MODE: "mock" })).toBe(
      false,
    );
    expect(
      isDevLoginEnabled({ NODE_ENV: "production", AUTH_MODE: "feishu-oauth" }),
    ).toBe(false);
  });
});
