// `GET /contribution/weight-config` —— 《接口》§3.6 行3，权限 `+SA`。
//
// 【fanout/contribution 接线】薄代理转发真实 apps/api，页面组件
// （`contribution/weight-config/page.tsx`）零改动——响应形状 `{data: [...]}`
// 与真实 `toWeightConfigView()` 一致。非 SA 越权访问由真实后端
// `VisibilityGuard` 返回真实 403，前端不加额外权限判断。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi("/contribution/weight-config");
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
