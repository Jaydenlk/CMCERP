// `GET /schedule/my-calendar` mock —— 《接口》§3.9 行3。
// `?simulateFeishuFailure=1` 供 Phase-2 走查边界场景（飞书日历同步失败仍可查看本地日程）演示用，
// 非契约字段，只在本 mock 路由内识别。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import { getMyCalendar } from "../../../../lib/mock-schedule-service";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const simulateFeishuFailure = request.nextUrl.searchParams.get("simulateFeishuFailure") === "1";
  const result = getMyCalendar(caller, simulateFeishuFailure);
  return NextResponse.json(result);
}
