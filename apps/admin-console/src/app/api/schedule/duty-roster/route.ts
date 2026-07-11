// `POST /schedule/duty-roster` + `GET /schedule/duty-roster` —— 《接口》§3.9 行1/行2。
//
// 【接线】fanout/schedule（docs/11-前端真api接线清单-2026-07-10.md §5 admin-console
// 推荐策略）：route.ts 保留、内部实现从"调 mock-schedule-service"改为"薄代理转发真实
// apps/api"，页面组件零改动（同一响应形状）。手法同 `../equipment/route.ts` 试点。
//
// 真实后端 `GET/POST /schedule/duty-roster` 挂了 `JwtAuthGuard`+`VisibilityGuard`
// （见 `schedule.controller.ts`），无 `mh_real_jwt` Cookie 时 `fetchRealApi` 抛 401，
// 与既有 mock 行为一致（未登录 → 401 UNAUTHENTICATED）。
//
// R9 核对：`GET` 的 `ST` 角色越权 `memberId` 由真实 `schedule.service.ts
// listDutyRoster()` 静默收窄为本人（非报错，逐字对齐既有 mock 手法注释），不是本路由
// 自造判断；`POST` 挂 `@VisibilityScope("DH+")`，非 DH+ 调用由真实 VisibilityGuard 拒绝
// （403），本代理层不做二次权限判断、不吞真实响应。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/schedule/duty-roster${search}`);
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

export async function POST(request: NextRequest): Promise<NextResponse> {
  const payload = await request.text();

  try {
    const response = await fetchRealApi(`/schedule/duty-roster`, {
      method: "POST",
      body: payload,
    });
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
