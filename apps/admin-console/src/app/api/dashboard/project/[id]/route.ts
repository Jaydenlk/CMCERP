// `GET /dashboard/project/:id` —— 《接口》§3.8 行2（权限 `DH+`|`+PL`(本组)）。
//
// 【接线：mock → 真实 apps/api】沿用 equipment 试点确立的薄代理模式，见
// `../overview/route.ts` 头部注释。真实后端 `getProjectDashboard()` 内部按
// `VisibilityGuard` + service 层"非 DH+ 需为本组组长"双重校验（见
// `dashboard.service.ts`），本层不做任何额外的权限判断或字段裁剪。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  try {
    const response = await fetchRealApi(`/dashboard/project/${encodeURIComponent(id)}`);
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
