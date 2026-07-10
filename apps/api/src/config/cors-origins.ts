// CORS 允许源解析 —— docs/11 §5 mobile-portal"页面组件直调真实 apps/api"策略
// 的前提条件（浏览器跨源请求需后端显式放行，本轮接线试点联调实测复现
// `apps/api` 此前完全未配置 CORS，`OPTIONS /api/v1/tasks` 预检直接 404）。
//
// 环境变量 `CORS_ORIGINS`：逗号分隔的允许源列表（如
// `http://localhost:3101,http://localhost:3102`）。未设置时回退到本地开发
// 默认值（admin-console/mobile-portal 常用本地端口），生产环境必须显式配置
// 真实域名（`ADMIN_CONSOLE_DOMAIN`/`MOBILE_PORTAL_DOMAIN` 对应的 https 完整
// origin），不得依赖此处的本地默认值。
const LOCAL_DEV_DEFAULT_ORIGINS = [
  "http://localhost:3100",
  "http://localhost:3101",
  "http://localhost:3102",
  "http://localhost:3103",
];

/**
 * 解析当前允许的 CORS 源列表。
 *
 * - `CORS_ORIGINS` 设置时：按逗号切分、trim、过滤空字符串，原样返回（生产/
 *   公测环境应显式设置为真实前端域名列表，不使用本地默认值）。
 * - 未设置时：返回本地开发默认端口集合（3100-3103，覆盖 admin-console/
 *   mobile-portal/landing 三个前端本地联调可能使用的端口）。
 */
export function resolveCorsOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.CORS_ORIGINS?.trim();
  if (!raw) {
    return LOCAL_DEV_DEFAULT_ORIGINS;
  }
  return raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}
