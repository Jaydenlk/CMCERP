// `GET /schedule/conflicts` mock —— 《接口》§3.9 行4。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import { getScheduleConflicts, MockScheduleError } from "../../../../lib/mock-schedule-service";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const params = request.nextUrl.searchParams;
  try {
    const data = getScheduleConflicts(caller, {
      memberId: params.get("memberId") ?? caller.memberId,
      startAt: params.get("startAt") ?? "",
      endAt: params.get("endAt") ?? "",
    });
    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof MockScheduleError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
