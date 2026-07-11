// `PATCH /contribution/weight-config/:dimension` —— 《接口》§3.6 行4，权限 `+SA`。
//
// 【fanout/contribution 接线】薄代理转发真实 apps/api，页面组件
// （`contribution/weight-config/page.tsx` handleSave()）零改动——请求体形状
// `{weightValue, effectiveFrom}` 与真实 `UpdateWeightConfigDto` 一致，响应形状
// `{weightConfig: {...}}` 与真实 `toWeightConfigView()` 一致。写操作只有
// DH+/SA 权限，真实后端用 `VisibilityGuard` 真实校验，越权收到真实 403，
// 前端不加额外权限拦截。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ dimension: string }> },
): Promise<NextResponse> {
  const { dimension } = await params;
  const body = await request.json().catch(() => ({}));

  try {
    const response = await fetchRealApi(`/contribution/weight-config/${dimension}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
    const responseBody = await forwardRealApiResponseBody(response);
    return NextResponse.json(responseBody, { status: response.status });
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
