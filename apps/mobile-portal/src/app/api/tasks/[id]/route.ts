// `GET /tasks/:id` mock — 《接口》§3.2 行 3。
import { NextRequest, NextResponse } from "next/server";
import { MockTaskError, getTaskForMember } from "../../../../lib/mock-task-service";
import { memberIdFromRequest } from "../../../../lib/mock-request-identity";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const { id } = await params;
    const memberId = memberIdFromRequest(request);
    const task = getTaskForMember(memberId, id);
    return NextResponse.json({ data: task });
  } catch (err) {
    if (err instanceof MockTaskError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
