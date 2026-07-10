// 角色路由守卫 — 《任务卡》T09 交付物。
//
// 命名说明：Next.js 16 将 `middleware.ts` 约定重命名为 `proxy.ts`（导出函数名
// 同步从 `middleware` 改为 `proxy`，行为不变，`middleware.ts` 仍可用但已标记
// deprecated，`next build` 会输出迁移提示）；本仓库为全新 Next 16 项目，直接
// 采用新约定，不引入即将废弃的写法。
//
// 当前范围（侦察段核实，机械可判定）：未登录访问受保护路由 → 重定向登录页
// （任务卡行 540）。按角色细分不同路由的可见性规则依赖各业务页面任务
// （T14/T21/T22/T27/T38/T41 等）落地后逐步增量到本文件，本任务先建立
// "认证层"守卫骨架，不编造尚不存在的业务路由规则。
//
// 返修记录（AUDIT-WIRE-A.md §4.1，双轨鉴权 P0 修复）：此前本文件只认旧
// mock Cookie（`mh_token`），对试点迁移新增的真实 JWT Cookie（`mh_real_jwt`，
// 见 `lib/real-session.ts`）一无所知——一个只持有真实登录凭证、没有 mock
// session cookie 的用户，请求在到达 route.ts 之前就被本中间件拦截重定向到
// `/login`，永远到不了"薄代理→真实 apps/api"的试点路由（equipment 等）。
// 现在两个 cookie 任一存在即视为已登录放行（`hasSession` 判据从单一
// mock cookie 扩展为"mock cookie 或 真实 JWT cookie"），使真实用户单靠
// `mh_real_jwt` 一个 cookie 即可穿透中间件——这是 fan-out 前必须打通的地基，
// 63 个待迁移路由继承的正是这一条门禁判断。mock-session 体系本身
// （`mh_token`/`decodeMockToken` 等）尚未删除，因为仍有大量未迁移路由依赖
// 其内部角色字段做 mock 逻辑分支，删除超出本次返修范围（见 runbook）。
import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME } from "./lib/mock-session";
import { REAL_SESSION_COOKIE_NAME } from "./lib/real-session";

/** 无需登录即可访问的路径前缀（登录/注册相关页面 + 其 mock API + Next 静态资源）。 */
const PUBLIC_PATH_PREFIXES = ["/login", "/api/auth", "/_next", "/favicon.ico"];

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  // 单轨判据：mock cookie 与真实 JWT cookie 任一存在即视为已登录（见上方
  // 返修记录）。两者语义都是"这个请求携带了某种已认证会话"，中间件层不
  // 关心究竟是哪一种——真正区分"走 mock 还是走真实转发"的逻辑在各 route.ts
  // 内部（如 `api/equipment/route.ts` 用 `real-session.ts` 转发）。
  const hasSession =
    Boolean(request.cookies.get(SESSION_COOKIE_NAME)?.value) ||
    Boolean(request.cookies.get(REAL_SESSION_COOKIE_NAME)?.value);

  if (isPublicPath(pathname)) {
    // 已登录成员不需要再看登录页，直接送回首页（不影响 mock 回调/API 路径）。
    if (pathname === "/login" && hasSession) {
      return NextResponse.redirect(new URL("/home", request.url));
    }
    return NextResponse.next();
  }

  if (!hasSession) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("redirect", pathname);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
