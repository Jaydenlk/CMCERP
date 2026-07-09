// `POST /recruitment/applications/batch-review` mock —— 批量审批提交（《架构》
// §4.3 深链一次性授权判据，同 T14 `tasks/batch-dispatch/route.ts` 手法）。
// token 无效/失效一律 409 + "链接已失效"（与 T14 文案口径一致，不另造新文案）。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../../lib/mock-role";
import {
  batchReviewApplications,
  MockRecruitmentError,
  validateBatchToken,
} from "../../../../../lib/mock-recruitment-service";

interface BatchReviewBody {
  token?: unknown;
  applicationIds?: unknown;
  decision?: unknown;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const body = (await request.json().catch(() => ({}))) as BatchReviewBody;
  const token = typeof body.token === "string" ? body.token : null;
  const { valid } = validateBatchToken(token);
  if (!valid) {
    return NextResponse.json(
      { error: { code: "STATE_TRANSITION_ILLEGAL", message: "链接已失效" } },
      { status: 409 },
    );
  }
  if (!Array.isArray(body.applicationIds) || body.applicationIds.length === 0) {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "至少选择一条报名记录再提交" } },
      { status: 400 },
    );
  }
  if (body.decision !== "approved" && body.decision !== "rejected") {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "审批决定必须是「通过」或「驳回」" } },
      { status: 400 },
    );
  }

  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  try {
    const result = batchReviewApplications(caller, body.applicationIds as string[], body.decision);
    return NextResponse.json({ data: result });
  } catch (err) {
    if (err instanceof MockRecruitmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
