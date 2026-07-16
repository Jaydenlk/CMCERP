// `GET /auth/feishu/callback` —— 《接口》§2.1 行2（权限 `PUBLIC`）。
//
// 【B-AUTH 接线】薄代理转发真实 apps/api（同 authorize-url，登录前入口，不
// 走 `fetchRealApi`）。成功分支（`{token, member}`）写入真实会话 Cookie
// `mh_real_jwt`（`real-session.ts` 与 `proxy.ts` 认的同一个），不再写 mock
// 的 `mh_token`——单轨，与 `dev-login` route 的既有模式一致。
// 查无绑定成员分支（`{needsRegistration:true, feishuUserId}`）不设 cookie，
// 原样透传给前端回调落地页处理（该页面已按此形状消费，见
// `app/(auth)/login/callback/page.tsx`）。
import { NextRequest, NextResponse } from "next/server";
import { apiInternalBaseUrl, REAL_SESSION_COOKIE_NAME } from "../../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const code = request.nextUrl.searchParams.get("code") ?? "";
  const state = request.nextUrl.searchParams.get("state") ?? "";
  const search = `?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`;

  const upstream = await fetch(`${apiInternalBaseUrl()}/auth/feishu/callback${search}`, {
    cache: "no-store",
  });
  const body = (await upstream.json().catch(() => ({}))) as {
    token?: string;
    member?: unknown;
    needsRegistration?: true;
    feishuUserId?: string;
  };
  const response = NextResponse.json(body, { status: upstream.status });

  if (upstream.ok && typeof body.token === "string") {
    response.cookies.set(REAL_SESSION_COOKIE_NAME, body.token, {
      httpOnly: true,
      sameSite: "lax",
      // 波P⑤生产配置安全检查：见 ../dev-login/route.ts 同名字段注释——
      // 按 NODE_ENV 而非硬编码 true，兼容本地明文 HTTP 联调。
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 8,
    });
  }

  return response;
}
