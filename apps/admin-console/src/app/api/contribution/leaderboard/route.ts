// `GET /contribution/leaderboard` mock —— 《接口》§3.6 行2。
// ★ 角色分级脱敏（2026-07-09 用户拍板，见 `mock-contribution-service.ts`
// `getLeaderboard()` 头部注释）：响应体新增 `view` 字段区分两档形状，前端据
// `view` 渲染不同 UI，不是同一形状里"部分字段为 null 靠前端猜测隐藏含义"。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import { getLeaderboard } from "../../../../lib/mock-contribution-service";
import type { MockContributionMemberDepartment } from "../../../../lib/mock-contribution-data";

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
  const department = params.get("department") as MockContributionMemberDepartment | null;
  const result = getLeaderboard(caller, {
    department: department ?? undefined,
    fromDate: params.get("fromDate") ?? undefined,
    toDate: params.get("toDate") ?? undefined,
  });
  return NextResponse.json(result);
}
