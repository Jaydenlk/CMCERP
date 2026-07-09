// `POST /knowledge/items/:id/publish` mock —— 《接口》§3.7 行4。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../../../lib/mock-role";
import { publishKnowledgeItem, MockKnowledgeError } from "../../../../../../lib/mock-knowledge-service";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const { id } = await params;
  try {
    const item = publishKnowledgeItem(caller, id);
    return NextResponse.json({ data: item });
  } catch (err) {
    if (err instanceof MockKnowledgeError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
