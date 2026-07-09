// `GET /contribution/ledger` mock —— 《接口》§3.6 行1。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import { getLedger, MockContributionError } from "../../../../lib/mock-contribution-service";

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
  try {
    const result = getLedger(caller, {
      memberId: params.get("memberId") ?? undefined,
      fromDate: params.get("fromDate") ?? undefined,
      toDate: params.get("toDate") ?? undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MockContributionError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
