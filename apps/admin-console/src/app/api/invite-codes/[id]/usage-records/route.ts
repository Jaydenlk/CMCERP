// `GET /invite-codes/:id/usage-records` mock —— 《数据模型》§12.3
// `InviteCodeUsageRecord`，供邀请码管理页"查看使用记录"就地展开使用（PRD
// §4.13"可随时查看使用记录"）。真实后端暂未在《接口》§3.11 落地独立 REST
// 端点查询该实体，Phase-2 联调需核对是否需要补一个同名/等价端点（同
// `mock-recruitment-data.ts` 头部注释披露的口径）。
import { NextResponse } from "next/server";
import { readMockSession } from "../../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../../lib/mock-role";
import { listInviteCodeUsageRecords, MockRecruitmentError } from "../../../../../lib/mock-recruitment-service";
import { assertInviteCodeUsageRecordList } from "../../../../../lib/bff-contracts/invite-usage-records";
import { BffContractError, contractErrorBody, internalErrorBody } from "../../../../../lib/bff-contracts/common";

export async function GET(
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
    const result = listInviteCodeUsageRecords(caller, id);
    return NextResponse.json(assertInviteCodeUsageRecordList(result));
  } catch (err) {
    if (err instanceof MockRecruitmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
