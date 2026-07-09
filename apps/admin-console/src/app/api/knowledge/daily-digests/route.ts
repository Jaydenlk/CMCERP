// `GET /knowledge/daily-digests` mock —— 《接口》§3.7 行7。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import { listDailyDigests, MockKnowledgeError } from "../../../../lib/mock-knowledge-service";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const date = request.nextUrl.searchParams.get("date") ?? undefined;
  try {
    const data = listDailyDigests(caller, date);
    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof MockKnowledgeError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
