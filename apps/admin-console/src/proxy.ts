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
import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME } from "./lib/mock-session";

/** 无需登录即可访问的路径前缀（登录/注册相关页面 + 其 mock API + Next 静态资源）。 */
const PUBLIC_PATH_PREFIXES = ["/login", "/api/auth", "/_next", "/favicon.ico"];

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  const hasSession = Boolean(request.cookies.get(SESSION_COOKIE_NAME)?.value);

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
