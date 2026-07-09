// `GET /tasks/:id/handoff-packets` mock — 《接口》§3.3 行 2。
import { NextRequest, NextResponse } from "next/server";
import { MockHandoffError, listHandoffPacketsForTask } from "../../../../../lib/mock-handoff-service";
import { memberIdFromRequest } from "../../../../../lib/mock-request-identity";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const { id } = await params;
    const memberId = memberIdFromRequest(request);
    const packets = listHandoffPacketsForTask(memberId, id);
    return NextResponse.json({ data: packets });
  } catch (err) {
    if (err instanceof MockHandoffError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
