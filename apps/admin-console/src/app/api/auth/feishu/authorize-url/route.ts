// `GET /auth/feishu/authorize-url` mock — 《接口》§2.1 行 1。
// [待EXT2] 真实实现见 `apps/api/src/modules/auth/auth.service.ts#buildFeishuAuthorizeUrl`；
// 本 mock 无法装配真实 DataSource，故用同构 Next route handler 承接前端联调。
import { NextRequest, NextResponse } from "next/server";
import { buildFeishuAuthorizeUrl, MockAuthError } from "../../../../../lib/mock-auth-service";

export function GET(request: NextRequest): NextResponse {
  const redirect = request.nextUrl.searchParams.get("redirect") ?? undefined;
  try {
    return NextResponse.json(buildFeishuAuthorizeUrl(redirect));
  } catch (err) {
    if (err instanceof MockAuthError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
