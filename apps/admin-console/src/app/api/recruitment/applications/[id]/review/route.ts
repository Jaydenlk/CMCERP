// `POST /recruitment/applications/:id/review` —— 《接口》§3.11 行2。
//
// 【接线】波B-RECRUIT：薄代理转发真实 apps/api（`recruitment.controller.ts`
// `reviewApplication`，权限 `DH+`）。请求体校验（`decision` 必须是
// approved/rejected）由真实 `ReviewApplicationDto` + `ValidationPipe` 判定，
// 本层不重复判断（R9/§8 决策树：不在薄代理层伪造校验）。真实响应
// `{ application }` 原样透传。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../../lib/real-session";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const payload = await request.json().catch(() => ({}));

  try {
    const response = await fetchRealApi(`/recruitment/applications/${id}/review`, {
      method: "POST",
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
