// `POST /tasks/:id/review` mock —— 《接口》§3.2 行10。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../lib/mock-session";
import { MockTaskError, reviewTask } from "../../../../../lib/mock-task-service";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  try {
    const result = reviewTask(id, body, { memberId: session.memberId, baseRole: session.baseRole });
    return NextResponse.json({ data: result });
  } catch (err) {
    if (err instanceof MockTaskError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
