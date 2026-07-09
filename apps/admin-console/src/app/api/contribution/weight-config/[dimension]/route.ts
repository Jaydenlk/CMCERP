// `PATCH /contribution/weight-config/:dimension` mock —— 《接口》§3.6 行4，权限 `+SA`。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../../lib/mock-role";
import { MockContributionError, updateWeightConfig } from "../../../../../lib/mock-contribution-service";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ dimension: string }> },
): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const { dimension } = await params;
  const body = await request.json().catch(() => ({}));
  try {
    const result = updateWeightConfig(caller, dimension, body);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MockContributionError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
