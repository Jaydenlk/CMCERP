// `GET /invite-codes/:id/usage-records` —— G42（docs/23 §5 后端缺口，已于
// dev@30e1441 补齐 `RecruitmentController_listInviteCodeUsageRecords`）。
//
// 【接线】波B-RECRUIT：薄代理转发真实 apps/api。响应形状
// `InviteCodeUsageRecordListResponseDto`（`id`/`inviteCodeId`/
// `usedByMemberId`/`usedByMemberName`/`usedAt`）与既有 BFF 契约校验器
// `assertInviteCodeUsageRecordList` 字段集合逐一对齐，继续复用不改写。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";
import { assertInviteCodeUsageRecordList } from "../../../../../lib/bff-contracts/invite-usage-records";
import { BffContractError, contractErrorBody } from "../../../../../lib/bff-contracts/common";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  try {
    const response = await fetchRealApi(`/invite-codes/${id}/usage-records`);
    if (!response.ok) {
      const body = await forwardRealApiResponseBody(response);
      return NextResponse.json(body, { status: response.status });
    }
    const body = await forwardRealApiResponseBody(response);
    return NextResponse.json(assertInviteCodeUsageRecordList(body));
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status },
      );
    }
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    throw err;
  }
}
