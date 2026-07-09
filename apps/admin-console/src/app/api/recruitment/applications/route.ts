// `GET /recruitment/applications` mock —— 《接口》§3.11 行1。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import { listApplications, MockRecruitmentError } from "../../../../lib/mock-recruitment-service";
import type { MockRecruitmentApplicationStatus } from "../../../../lib/mock-recruitment-data";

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
  const status = params.get("status") as MockRecruitmentApplicationStatus | null;
  const page = params.get("page") ? Number(params.get("page")) : undefined;
  const pageSize = params.get("pageSize") ? Number(params.get("pageSize")) : undefined;

  try {
    const result = listApplications(caller, { status: status ?? undefined, page, pageSize });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof MockRecruitmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
