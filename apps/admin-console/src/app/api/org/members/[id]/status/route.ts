// `PATCH /org/members/:id/status` —— 《接口》§3.1 行4，权限 `DH+`。
//
// 【D1-ORG 接线】薄代理转发真实 apps/api。真实端点迁 `departed` 前会做设备/
// 任务未结清校验，拒绝时返回 422 `BUSINESS_RULE_REJECTED` 并在响应体附带
// `outstandingTaskIds`/`outstandingEquipmentIds`（`org-http-error.util.ts
// businessRuleRejected()`），本层原样透传，不裁剪这两个字段。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../../lib/real-session";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const payload = await request.json().catch(() => ({}));

  try {
    const response = await fetchRealApi(`/org/members/${id}/status`, {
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
