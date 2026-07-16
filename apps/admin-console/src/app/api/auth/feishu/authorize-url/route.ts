// `GET /auth/feishu/authorize-url` —— 《接口》§2.1 行1（权限 `PUBLIC`，未登录可调）。
//
// 【B-AUTH 接线】薄代理转发真实 apps/api，不走 `real-session.ts` 的
// `fetchRealApi`（该封装会在无 `mh_real_jwt` 时抛 401——但本端点是登录前
// 入口，未登录调用是正常路径，不能当鉴权失败处理）。真实
// `AuthController_getAuthorizeUrl` 标注 `@VisibilityScope("PUBLIC")`，
// 后端本身不挂 `JwtAuthGuard`，直连即可。
import { NextRequest, NextResponse } from "next/server";
import { apiInternalBaseUrl } from "../../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const redirect = request.nextUrl.searchParams.get("redirect");
  const search = redirect ? `?redirect=${encodeURIComponent(redirect)}` : "";

  const upstream = await fetch(`${apiInternalBaseUrl()}/auth/feishu/authorize-url${search}`, {
    cache: "no-store",
  });
  const body = await upstream.json().catch(() => ({}));
  return NextResponse.json(body, { status: upstream.status });
}
