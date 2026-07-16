// `PATCH /invite-codes/:id/revoke` —— 《接口》§3.11 行6。
//
// 【接线】波B-RECRUIT：薄代理转发真实 apps/api。硬约束（《数据模型》
// §12.2.1）：`exhausted`/`expired`/`revoked` 三个终态无任何回到 `active` 的
// 迁移；已终态再作废由真实 `recruitment.service.ts revokeInviteCode()` 判
// `resolveEffectiveInviteCodeStatus()` 拒绝，返回 409
// `STATE_TRANSITION_ILLEGAL`，本层原样透传不重复判断。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";

export async function PATCH(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  try {
    const response = await fetchRealApi(`/invite-codes/${id}/revoke`, { method: "PATCH" });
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
