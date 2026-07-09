// `POST /schedule/duty-roster` + `GET /schedule/duty-roster` mock —— 《接口》§3.9 行1/行2。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import { createDutyRoster, listDutyRoster, MockScheduleError } from "../../../../lib/mock-schedule-service";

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
  const data = listDutyRoster(caller, {
    memberId: params.get("memberId") ?? undefined,
    rangeStart: params.get("rangeStart") ?? undefined,
    rangeEnd: params.get("rangeEnd") ?? undefined,
  });
  return NextResponse.json({ data });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const body = await request.json().catch(() => ({}));
  try {
    const result = createDutyRoster(caller, body);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MockScheduleError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
