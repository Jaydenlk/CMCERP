// `GET /dashboard/overview` mock —— 《接口》§3.8 行1。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import {
  getDashboardOverview,
  MockDashboardError,
  type DashboardRange,
} from "../../../../lib/mock-dashboard-service";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const range = (request.nextUrl.searchParams.get("range") as DashboardRange | null) ?? undefined;
  try {
    const data = getDashboardOverview(caller, range);
    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof MockDashboardError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
