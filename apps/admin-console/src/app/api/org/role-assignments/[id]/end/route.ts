// `PATCH /org/role-assignments/:id/end` —— 《接口》§3.1 行8，权限 `DH+`。
//
// 【D1-ORG 接线】薄代理转发真实 apps/api。真实响应
// `{roleAssignment: RoleAssignmentView}`，原样透传。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../../lib/real-session";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const payload = await request.json().catch(() => ({}));

  try {
    const response = await fetchRealApi(`/org/role-assignments/${id}/end`, {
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
