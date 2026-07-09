// `GET /dashboard/me` mock —— 《接口》§3.8 行3，`SELF`，只聚合调用者自己的数据。
import { NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import { getMyDashboard } from "../../../../lib/mock-dashboard-service";

export async function GET(): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const data = getMyDashboard(caller);
  return NextResponse.json({ data });
}
