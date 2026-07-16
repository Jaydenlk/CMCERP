// `POST /api/auth/dev-login` —— admin-console 侧真实登录桥接（返修新增，
// AUDIT-WIRE-A.md §4.1 双轨鉴权修复的配套端到端自证入口）。
//
// 背景：`real-session.ts`/`proxy.ts` 已能识别真实 JWT Cookie（`mh_real_jwt`），
// 但此前没有任何 admin-console 侧的 route.ts 会写入这个 Cookie——试点阶段
// 只能靠 Playwright `context.addCookies()` 或 curl 手工种入，真实用户走正常
// 登录页面完全无法拿到这个 Cookie（登录三件套 route.ts 切真实后端是更大的
// "剩余迁移"任务，见 runbook 第78行"P0：登录三件套...切真实后端"，非本次
// 返修范围）。
//
// 本路由是这之间的最小桥接：转发到真实 apps/api 的 `POST /auth/dev-login`
// （仅 AUTH_MODE=jwt-passthrough 模式响应，其余 404，双保险见
// `apps/api/src/config/auth-mode.ts`），拿到真实 JWT 后**只设一个 Cookie**
// （`mh_real_jwt`，与 `real-session.ts`/`proxy.ts` 同一个），不写
// `mh_token`——验证"单 cookie 走通试点路由"这条自证要求。
//
// 仅用于联调/端到端自证，不是《接口设计》登记的业务契约端点；生产环境下
// 该请求会被真实 apps/api 的 dev-login 双保险拒绝（404），本路由原样
// 透传其状态码，不额外加一层"生产遮罩"，因为下游已经足够安全。
import { NextRequest, NextResponse } from "next/server";
import { REAL_SESSION_COOKIE_NAME } from "../../../../lib/real-session";

function apiInternalBaseUrl(): string {
  const url = process.env.API_INTERNAL_BASE_URL ?? process.env.NEXT_PUBLIC_API_BASE_URL;
  if (!url) {
    throw new Error(
      "API_INTERNAL_BASE_URL（或 NEXT_PUBLIC_API_BASE_URL）未配置，无法转发到真实 apps/api，见 .env.example",
    );
  }
  return url;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const body = await request.json().catch(() => ({}));

  const upstream = await fetch(`${apiInternalBaseUrl()}/auth/dev-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });

  const responseBody = await upstream.json().catch(() => ({}));
  const response = NextResponse.json(responseBody, { status: upstream.status });

  if (upstream.ok && typeof responseBody?.token === "string") {
    // 单轨：只设真实 JWT Cookie，不再同时写 mock 的 mh_token（返修前的
    // 手工验证方式需要同时伪造两个 cookie 才能穿透，这正是双轨问题本身）。
    response.cookies.set(REAL_SESSION_COOKIE_NAME, responseBody.token, {
      httpOnly: true,
      sameSite: "lax",
      // 波P⑤生产配置安全检查：`secure` 按 NODE_ENV 而非硬编码 true——本地
      // 开发/联调走明文 HTTP（localhost），硬编码 true 会导致浏览器拒绝
      // 写入该 Cookie（Secure 属性要求 HTTPS 上下文）。生产环境
      // `NODE_ENV=production` 时该端点本就被 `isDevLoginEnabled()` 双保险
      // 拒绝 404（见 auth-mode.ts），此处的 secure 属性是即使双保险失效
      // 时的第三层纵深防御（Cookie 本身也不会被明文 HTTP 中间人窃取）。
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 8,
    });
  }

  return response;
}
