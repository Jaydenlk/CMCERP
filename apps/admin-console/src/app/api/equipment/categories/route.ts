// `GET /equipment/categories` —— 《接口》§3.5 行1（全体可见）。
//
// 【接线】fanout/equipment：薄代理转发真实 apps/api，同 `../route.ts`（GET
// /equipment 试点样板）同一模式。真实端点无查询参数，响应已是
// `{ data: EquipmentCategory[] }` 形状，原样透传，不需要 key 改写。
//
// 真实 `GET /equipment/categories` 挂了 `JwtAuthGuard`（全体可见，
// `VisibilityScope("SELF|DH+|+PL|+EM|+SA")`），无 `mh_real_jwt` Cookie 时
// `fetchRealApi` 抛 401，与既有 mock 行为一致（未登录 → 401 UNAUTHENTICATED）。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi("/equipment/categories");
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
