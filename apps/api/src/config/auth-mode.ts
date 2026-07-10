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
 * 生产环境断言：NODE_ENV=production 时只允许 AUTH_MODE=feishu-oauth，其余
 * 一律 fail-fast 抛错拒绝启动。
 *
 * 返修记录（AUDIT-WIRE-A.md §2.4，R4 FAIL 后按 docs/11 §4.3 原设计收紧）：
 * 原实现只堵 `production+mock`，对 `production+jwt-passthrough` 完全放行——
 * 但 `jwt-passthrough` 的本质是"dev-login 可对任意学号签发真实 JWT，零密码
 * 校验"，是不折不扣的假登录机制，一旦被部署到生产/公测环境，等价于任何
 * 有网络访问权限的人都能冒充任意成员身份。docs/11 §4.3 原文档表述的判据是
 * "仅在 NODE_ENV!==production 时启用 dev-login"，即生产环境的唯一合法终态
 * 是 feishu-oauth（真实飞书 OAuth），不存在"生产环境+过渡态"这种中间状态。
 *
 * 因此本函数不再只针对 mock 单点拦截，而是用白名单方式收紧：生产环境下
 * AUTH_MODE 取值只要不是 feishu-oauth（无论 mock 还是 jwt-passthrough）
 * 一律拒启。本函数在 main.ts bootstrap 最前置调用（早于 NestFactory.create），
 * 任一非法组合即抛错，进程非零退出。
 *
 * 同时对非法 AUTH_MODE 值也会经 resolveAuthMode() 抛错（配置拼写错误兜底）。
 */
export function assertAuthMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  const mode = resolveAuthMode(env);
  const nodeEnv = env.NODE_ENV?.trim();
  if (nodeEnv === "production" && mode !== "feishu-oauth") {
    throw new Error(
      `启动断言失败：NODE_ENV=production 且 AUTH_MODE=${mode}。` +
        "生产/公测环境只允许 AUTH_MODE=feishu-oauth（真实飞书 OAuth），" +
        "禁止 mock（假登录）与 jwt-passthrough（dev-login 假登录过渡态，" +
        "见 docs/11 §4.3、AUDIT-WIRE-A.md §2.4 R4 红线）。" +
        "请将 AUTH_MODE 设为 feishu-oauth 后重启。",
    );
  }
  return mode;
}

/**
 * dev-login 端点是否允许挂载/响应——双保险：
 *   1) `NODE_ENV !== "production"`（生产环境下即使 AUTH_MODE 被误设为
 *      jwt-passthrough，也不由这一个判据单独决定是否放行 dev-login；
 *      本条件本身已足够独立于 AUTH_MODE 拦截生产）；
 *   2) `AUTH_MODE === "jwt-passthrough"`（非此模式端点 404，与此前行为一致）。
 * 两条件同时满足才为真，任一不满足 → dev-login 端点 404。
 *
 * 返修记录（AUDIT-WIRE-A.md §2.4）：此前仅判断 AUTH_MODE，从不检查
 * NODE_ENV，导致 `assertAuthMode()`（只堵 mock）与 `isDevLoginEnabled()`
 * （只堵非 jwt-passthrough）合力也堵不住 `production+jwt-passthrough`
 * 这一组合——两层检查用的是同一个"只看 AUTH_MODE"的判据，不构成独立保险。
 * 现在 `assertAuthMode()` 已经在 boot 期直接拒启该组合（生产只放行
 * feishu-oauth），本函数再叠加 NODE_ENV 判据作为运行期纵深防御第二层，
 * 即使未来 `assertAuthMode()` 的红线被意外放宽，dev-login 本身仍独立拒绝
 * 在生产环境响应。
 */
export function isDevLoginEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const nodeEnv = env.NODE_ENV?.trim();
  if (nodeEnv === "production") {
    return false;
  }
  return resolveAuthMode(env) === "jwt-passthrough";
}
