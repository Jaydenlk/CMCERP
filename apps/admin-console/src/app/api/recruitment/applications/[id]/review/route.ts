// `POST /recruitment/applications/:id/review` mock —— 《接口》§3.11 行2。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../../../lib/mock-role";
import { MockRecruitmentError, reviewApplication } from "../../../../../../lib/mock-recruitment-service";

interface ReviewBody {
  decision?: unknown;
  comment?: unknown;
}

export async function POST(
  request: NextRequest,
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
  const body = (await request.json().catch(() => ({}))) as ReviewBody;
  if (body.decision !== "approved" && body.decision !== "rejected") {
    return NextResponse.json(
      { error: { code: "VALIDATION_FAILED", message: "审批决定必须是「通过」或「驳回」" } },
      { status: 400 },
    );
  }

  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  try {
    const result = reviewApplication(caller, id, body.decision);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MockRecruitmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
