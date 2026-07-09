// `GET /dashboard/project/:id` mock —— 《接口》§3.8 行2。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../../lib/mock-role";
import { getProjectDashboard, MockDashboardError } from "../../../../../lib/mock-dashboard-service";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const { id } = await params;
  try {
    const data = getProjectDashboard(caller, id);
    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof MockDashboardError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
