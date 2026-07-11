// `GET /dashboard/export` —— 《接口》§3.8 行4（权限 `DH+`，导出范围过大→排队）。
//
// 【接线：mock → 真实 apps/api】沿用 equipment 试点确立的薄代理模式，见
// `../overview/route.ts` 头部注释。真实后端 `range==='semester'` 时返回 429
// RATE_LIMITED（`exportQueued()`，见 `dashboard-http-error.util.ts`），本层
// 原样透传状态码与包络，不在代理层重新判断/伪造排队逻辑。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/dashboard/export${search}`);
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
