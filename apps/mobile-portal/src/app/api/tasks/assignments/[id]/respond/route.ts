// `POST /tasks/assignments/:id/respond` mock — 《接口》§3.2 行 7。
import { NextRequest, NextResponse } from "next/server";
import {
  MockTaskError,
  respondToAssignment,
  type RespondDecision,
} from "../../../../../../lib/mock-task-service";
import { memberIdFromRequest } from "../../../../../../lib/mock-request-identity";

interface RespondBody {
  decision?: RespondDecision;
  declineReason?: string;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const { id } = await params;
    const memberId = memberIdFromRequest(request);
    const body = (await request.json().catch(() => ({}))) as RespondBody;

    if (body.decision !== "accept" && body.decision !== "decline") {
      return NextResponse.json(
        { error: { code: "VALIDATION_FAILED", message: "《响应结果》没填，选接受或拒绝" } },
        { status: 400 },
      );
    }

    const task = respondToAssignment(memberId, id, body.decision, body.declineReason);
    return NextResponse.json({ data: task });
  } catch (err) {
    if (err instanceof MockTaskError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
