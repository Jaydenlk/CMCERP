// `GET /dashboard/me` —— 《接口》§3.8 行3（权限 `SELF`，只聚合调用者自己的数据）。
//
// 【接线：mock → 真实 apps/api】沿用 equipment 试点确立的薄代理模式，见
// `overview/route.ts` 头部注释。真实后端 `getMyDashboard()` 恒以真实 JWT 解出
// 的 `callerId` 为目标成员 id，不接受客户端传参覆盖（`dashboard.service.ts`
// 头部注释"目标 id 恒取 callerId"），本层无需也不应额外传递成员 id。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi(`/dashboard/me`);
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
