// `GET /auth/feishu/callback` mock — 《接口》§2.1 行 2。
// 成功分支设置 `mh_token` Cookie（mock 会话，见 `lib/mock-session.ts` 顶部说明）。
import { NextRequest, NextResponse } from "next/server";
import { handleFeishuCallback, MockAuthError } from "../../../../../lib/mock-auth-service";
import { SESSION_COOKIE_NAME } from "../../../../../lib/mock-session";

export function GET(request: NextRequest): NextResponse {
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  try {
    const result = handleFeishuCallback(code, state);
    const response = NextResponse.json(result);
    if ("token" in result) {
      response.cookies.set(SESSION_COOKIE_NAME, result.token, {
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
  } catch (err) {
    if (err instanceof MockAuthError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
