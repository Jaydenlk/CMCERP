// `GET /contribution/ledger` —— 《接口》§3.6 行1，权限 `SELF|DH+`。
//
// 【fanout/contribution 接线】薄代理转发真实 apps/api，页面组件
// （`contribution/page.tsx`）零改动——查询参数 `memberId`/`fromDate`/`toDate`
// 原样透传querystring，响应形状 `{data: [...]}` 与真实 `toLedgerEntryView()`
// 一致（真实后端已挂 `VisibilityGuard`，越权由后端真实校验，前端不加判断）。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/contribution/ledger${search}`);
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
