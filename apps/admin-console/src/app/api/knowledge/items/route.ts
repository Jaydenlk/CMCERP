// `GET /knowledge/items` + `POST /knowledge/items` —— 《接口》§3.7 行1/行2。
//
// 【knowledge 模块接线】docs/11-前端真api接线清单-2026-07-10.md §5 admin-console
// 推荐策略：route.ts 保留、内部实现从"调 mock-knowledge-service"改为"薄代理转发
// 真实 apps/api"，页面组件零改动（同一响应形状），沿用
// `apps/admin-console/src/app/api/equipment/route.ts`（试点）确立的模式。
//
// 真实后端 `GET/POST /knowledge/items` 挂了 `JwtAuthGuard` + `VisibilityGuard`
// （R9：`GET items` 的 draft/pending_review 可见性过滤在
// `knowledge.service.ts listItems()` 查询层完成，本文件不做任何额外前端权限
// 判断，不绕过、不在前端补第二套判断）。
//
// 响应形状：真实 `listItems()`/`createItem()` 均已返回 `{data, meta?}`/`{data, queued?}`
// 形状（同 mock 契约），本文件原样透传，不做二次包装。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/knowledge/items${search}`);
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
    const response = await fetchRealApi("/knowledge/items", {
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
