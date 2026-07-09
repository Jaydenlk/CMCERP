// `PATCH /notification/rules/:triggerEvent` mock —— 《接口》§3.10 行2，权限 `+SA`。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../../lib/mock-role";
import { MockNotificationError, updateRule } from "../../../../../lib/mock-notification-service";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ triggerEvent: string }> },
): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const { triggerEvent } = await params;
  const body = await request.json().catch(() => ({}));
  try {
    const result = updateRule(caller, triggerEvent, body);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MockNotificationError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
