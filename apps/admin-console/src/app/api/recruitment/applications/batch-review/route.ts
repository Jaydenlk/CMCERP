import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../../lib/mock-role";
import { batchReviewApplications, MockRecruitmentError, validateBatchToken } from "../../../../../lib/mock-recruitment-service";
import { assertBatchReviewResult, consumeRecruitmentBatchToken } from "../../../../../lib/bff-contracts/batch-review";
import { BffContractError, contractErrorBody, internalErrorBody } from "../../../../../lib/bff-contracts/common";

interface BatchReviewBody { token?: unknown; applicationIds?: unknown; decision?: unknown }

export async function POST(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) return NextResponse.json({ error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as BatchReviewBody;
  const token = typeof body.token === "string" ? body.token : null;
  const tokenResult = validateBatchToken(token);
  if (!tokenResult.valid) return NextResponse.json({ error: { code: "STATE_TRANSITION_ILLEGAL", message: "链接已失效" } }, { status: 409 });
  if (!Array.isArray(body.applicationIds) || body.applicationIds.length === 0 || !body.applicationIds.every((id) => typeof id === "string")) {
    return NextResponse.json({ error: { code: "VALIDATION_FAILED", message: "至少选择一条报名记录再提交" } }, { status: 400 });
  }
  if (!body.applicationIds.every((id) => tokenResult.applications.some((application) => application.id === id))) {
    return NextResponse.json({ error: { code: "VALIDATION_FAILED", message: "只能审批 token 绑定的报名记录" } }, { status: 400 });
  }
  if (body.decision !== "approved" && body.decision !== "rejected") return NextResponse.json({ error: { code: "VALIDATION_FAILED", message: "审批决定必须是通过或驳回" } }, { status: 400 });
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  try {
    const result = assertBatchReviewResult(batchReviewApplications(caller, body.applicationIds as string[], body.decision));
    consumeRecruitmentBatchToken(token!);
    return NextResponse.json({ data: result });
  } catch (err) {
    if (err instanceof MockRecruitmentError) return NextResponse.json(err.toBody(), { status: err.status });
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
