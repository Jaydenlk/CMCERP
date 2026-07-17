// `GET /audit-logs` —— 《接口》§3.12 行1，权限 `DH+|+SA`。注意真实后端路径
// **不带** `privacy/` 前缀（`privacy.controller.ts` 用 `@Controller()` 类级
// 无前缀 + 方法级写完整路径），本层路由目录结构对齐真实路径，不臆造前缀。
//
// 【D1-PRIVACY 接线】薄代理转发真实 apps/api，query 透传（`actorMemberId`/
// `targetMemberId`/`actionType`/`from`/`to`/`page`/`pageSize`）。真实响应
// `{data, meta:{page,pageSize,total}}`，原样透传。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/audit-logs${search}`);
    const body = await forwardRealApiResponseBody(response);
    return NextResponse.json(body, { status: response.status });
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status },
      );
    }
    throw err;
  }
}
