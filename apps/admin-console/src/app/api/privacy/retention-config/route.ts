// `GET /privacy/retention-config` —— 《接口》§3.12 行2，权限 `+SA`。
//
// 【D1-PRIVACY 接线】薄代理转发真实 apps/api。真实响应是裸数组
// `DataRetentionConfig[]`（不是 `{data}` 包裹形状，见
// `privacy.service.ts#getRetentionConfigs()`），原样透传，不改写。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi("/privacy/retention-config");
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
