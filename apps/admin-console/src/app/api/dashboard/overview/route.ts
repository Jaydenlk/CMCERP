// `GET /dashboard/overview` —— 《接口》§3.8 行1（权限 `DH+`：本部门/全中心）。
//
// 【接线：mock → 真实 apps/api】沿用 `apps/admin-console/src/app/api/equipment/route.ts`
// 试点确立的薄代理模式：route.ts 内部实现从"调 mock-dashboard-service"改为
// "转发真实 apps/api"，页面组件零改动（响应形状一致，均为 `{ data: {...} }`）。
//
// 真实后端 `GET /dashboard/overview` 挂了 `JwtAuthGuard` + `VisibilityGuard`
// （`@VisibilityScope("DH+")`，见 `dashboard.controller.ts`），无 `mh_real_jwt`
// Cookie 时 `fetchRealApi` 抛 401，与既有 mock 行为一致（未登录 → 401
// UNAUTHENTICATED）；非 DH+ 角色访问 → 真实 VisibilityGuard 返回 403，本层
// 不做任何脱敏/降级伪造（R9：不藏字段、走真 Guard）。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/dashboard/overview${search}`);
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
