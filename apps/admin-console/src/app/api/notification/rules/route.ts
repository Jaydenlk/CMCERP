// `GET /notification/rules` mock —— 《接口》§3.10 行1，权限 `+SA`。
import { NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import { listRules, MockNotificationError } from "../../../../lib/mock-notification-service";

export async function GET(): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  try {
    const result = listRules(caller);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MockNotificationError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
