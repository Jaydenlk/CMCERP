// `POST /auth/invite-code/validate` —— 《接口》§2.1 行3（权限 `PUBLIC`）。
//
// 【B-AUTH 接线】薄代理转发真实 apps/api，登录前入口不走 `fetchRealApi`
// （无需 Bearer）。真实 DTO `ValidateInviteCodeDto` 仅要求 `codeValue`
// 为字符串，交给后端 `ValidationPipe` 校验；前端登录页已有客户端必填校验
// 兜底（`app/(auth)/login/page.tsx` `runClientValidation`），本层不重复
// 造一遍校验逻辑，原样转发请求体与响应。
import { NextRequest, NextResponse } from "next/server";
import { apiInternalBaseUrl } from "../../../../../lib/real-session";

export async function POST(request: NextRequest): Promise<NextResponse> {
  const payload = await request.json().catch(() => ({}));

  const upstream = await fetch(`${apiInternalBaseUrl()}/auth/invite-code/validate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  const body = await upstream.json().catch(() => ({}));
  return NextResponse.json(body, { status: upstream.status });
}
