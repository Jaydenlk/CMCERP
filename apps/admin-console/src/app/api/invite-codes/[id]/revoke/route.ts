// `PATCH /invite-codes/:id/revoke` mock —— 《接口》§3.11 行6。
//
// 硬约束（任务卡"禁止触碰清单"第1条，《数据模型》§12.2.1）：`exhausted`/
// `expired`/`revoked` 三个终态无任何回到 `active` 的迁移；已终态再作废一律
// 409 `STATE_TRANSITION_ILLEGAL`（错误语义见 `mock-recruitment-service.ts
// revokeInviteCode()`，与真实后端 `recruitment.service.ts` 同名方法逐字对齐）。
import { NextResponse } from "next/server";
import { readMockSession } from "../../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../../lib/mock-role";
import { MockRecruitmentError, revokeInviteCode } from "../../../../../lib/mock-recruitment-service";

export async function PATCH(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const { id } = await params;
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  try {
    const result = revokeInviteCode(caller, id);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MockRecruitmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
