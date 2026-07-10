// AUTH_MODE 三态开关（前端↔真 API 接线鉴权桥接地基，docs/11 §4.3 方案落地）。
//
// 三态语义（docs/11 §4.3）：
//   - mock            纯前端本地开发，无需 apps/api 运行。仅限本地开发；
//                     生产环境（NODE_ENV=production）下选到此值属"把假登录发到
//                     公测环境"的严重红线，本模块 assertAuthMode() 在 boot 期
//                     fail-fast 抛错拒启（见下）。
//   - jwt-passthrough 公测前第一阶段过渡态：apps/api 真实跑起来（真 JWT +
//                     passport-jwt + VisibilityGuard 全链路），飞书 OAuth 真实
//                     凭证尚未申请到时，用后端 dev-login 端点直接签发真实 JWT，
//                     先把 92 个真实端点的联调、字段契约核验做完。dev-login 端点
//                     仅在此模式下可用（其余模式 404），见 auth.controller.ts。
//   - feishu-oauth    生产终态：FEISHU_APP_ID/SECRET 填真实值，走真实飞书 OAuth。
//
// 默认值 mock：不显式设置 AUTH_MODE 时退回现状（纯前端 mock 会话），与接线工程
// 开工前的既有行为一致，保证增量、可灰度。

/** AUTH_MODE 合法取值集合（docs/11 §4.3 三态）。 */
export const AUTH_MODES = ["mock", "jwt-passthrough", "feishu-oauth"] as const;

export type AuthMode = (typeof AUTH_MODES)[number];

/** AUTH_MODE 默认值——未显式配置时退回纯前端 mock 会话（现状，最小惊讶）。 */
export const DEFAULT_AUTH_MODE: AuthMode = "mock";

/**
 * 从 process.env 解析当前 AUTH_MODE。
 *
 * - 未设置 → 返回默认值 mock。
 * - 设置了非法值 → 抛错（配置错误必须 fail-fast，不静默退回默认值，避免拼写
 *   错误如 `jwt-passthough` 被悄悄当成 mock 跑起来）。
 */
export function resolveAuthMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  const raw = env.AUTH_MODE?.trim();
  if (!raw) {
    return DEFAULT_AUTH_MODE;
  }
  if ((AUTH_MODES as readonly string[]).includes(raw)) {
    return raw as AuthMode;
  }
  throw new Error(
    `AUTH_MODE 取值非法："${raw}"。合法值：${AUTH_MODES.join(" | ")}（见 docs/11 §4.3）。`,
  );
}

/**
 * 生产环境断言：NODE_ENV=production 且 AUTH_MODE=mock 时抛错拒绝启动。
 *
 * docs/11 §4.3 硬红线："检测 NODE_ENV=production 时若 AUTH_MODE=mock 直接抛错
 * 阻止启动，防止误发布'假登录'到公测环境"。本函数在 main.ts bootstrap 最前置
 * 调用（早于 NestFactory.create），任一非法组合即抛错，进程非零退出。
 *
 * 同时对非法 AUTH_MODE 值也会经 resolveAuthMode() 抛错（配置拼写错误兜底）。
 */
export function assertAuthMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  const mode = resolveAuthMode(env);
  const nodeEnv = env.NODE_ENV?.trim();
  if (nodeEnv === "production" && mode === "mock") {
    throw new Error(
      "启动断言失败：NODE_ENV=production 且 AUTH_MODE=mock。" +
        "生产/公测环境禁止使用 mock 假登录模式（docs/11 §4.3 红线）。" +
        "请将 AUTH_MODE 设为 jwt-passthrough 或 feishu-oauth 后重启。",
    );
  }
  return mode;
}

/** dev-login 端点是否允许挂载/响应——仅 jwt-passthrough 模式为真（其余模式端点 404）。 */
export function isDevLoginEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveAuthMode(env) === "jwt-passthrough";
}
