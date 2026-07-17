// `PATCH /privacy/retention-config/:dataCategory` —— 《接口》§3.12 行3，权限
// `+SA`。
//
// 【D1-PRIVACY 接线】薄代理转发真实 apps/api。真实响应是单个
// `DataRetentionConfig`（不是 `{data}`/`{config}` 包裹形状），原样透传。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ dataCategory: string }> },
): Promise<NextResponse> {
  const { dataCategory } = await params;
  const payload = await request.json().catch(() => ({}));

  try {
    const response = await fetchRealApi(`/privacy/retention-config/${dataCategory}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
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
