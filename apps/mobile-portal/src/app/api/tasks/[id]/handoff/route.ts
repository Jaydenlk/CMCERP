// `POST /tasks/:id/handoff` mock — 《接口》§3.3 行 1。
import { NextRequest, NextResponse } from "next/server";
import {
  MockHandoffError,
  initiateHandoff,
  type InitiateHandoffInput,
} from "../../../../../lib/mock-handoff-service";
import { memberIdFromRequest } from "../../../../../lib/mock-request-identity";

type HandoffBody = Partial<InitiateHandoffInput>;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const { id } = await params;
    const memberId = memberIdFromRequest(request);
    const body = (await request.json().catch(() => ({}))) as HandoffBody;

    if (!body.toMemberId) {
      return NextResponse.json(
        { error: { code: "VALIDATION_FAILED", message: "《接手人》没选，选一个人再提交" } },
        { status: 400 },
      );
    }
    if (!body.materialLocationUrl) {
      return NextResponse.json(
        { error: { code: "VALIDATION_FAILED", message: "素材位置没填，交接包必须带上素材链接" } },
        { status: 400 },
      );
    }

    const packet = initiateHandoff(memberId, id, {
      toMemberId: body.toMemberId,
      progressSummary: body.progressSummary,
      materialLocationUrl: body.materialLocationUrl,
      completedSummary: body.completedSummary,
      remainingSummary: body.remainingSummary,
      notesAndPitfalls: body.notesAndPitfalls,
    });
    return NextResponse.json({ data: packet });
  } catch (err) {
    if (err instanceof MockHandoffError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
