// `GET /tasks` mock — 《接口》§3.2 行 2。
import { NextRequest, NextResponse } from "next/server";
import { MockTaskError, listTasksForMember } from "../../../lib/mock-task-service";
import { memberIdFromRequest } from "../../../lib/mock-request-identity";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const memberId = memberIdFromRequest(request);
    const tasks = listTasksForMember(memberId);
    return NextResponse.json({ data: tasks });
  } catch (err) {
    if (err instanceof MockTaskError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
