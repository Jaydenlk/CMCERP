// `GET /equipment` —— 《接口》§3.5 行3（全体可见）。
//
// 【试点迁移】docs/11-前端真api接线清单-2026-07-10.md §5 admin-console 推荐策略：
// route.ts 保留、内部实现从"调 mock-equipment-service"改为"薄代理转发真实
// apps/api"，页面组件零改动（同一响应形状）。这是本轮"接线试点"选定的 2 个路由之一
// （另一个是 mobile-portal 的 GET /tasks）。
//
// 真实后端 `GET /equipment` 挂了 `JwtAuthGuard`（见 `equipment.controller.ts`），
// 无 `mh_real_jwt` Cookie 时 `fetchRealApi` 抛 401，与既有 mock 行为一致
// （未登录 → 401 UNAUTHENTICATED），未绕过真实 VisibilityGuard（R9）。
//
// 剩余全部 equipment 相关 route.ts（categories/borrow-records 等）与其余 63
// 个 route.ts 尚未迁移，见 worktree 根 `runbook-剩余迁移.md`。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/equipment${search}`);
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
