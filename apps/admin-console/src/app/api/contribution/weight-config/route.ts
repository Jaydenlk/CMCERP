// `GET /contribution/weight-config` mock —— 《接口》§3.6 行3，权限 `+SA`。
import { NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import { getWeightConfig, MockContributionError } from "../../../../lib/mock-contribution-service";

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
    const result = getWeightConfig(caller);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MockContributionError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
