// `GET /knowledge/review-queue` mock —— 发布审核队列聚合视图（同
// `mock-task-service.ts listPendingApprovals()` 既有先例，见
// `mock-knowledge-service.ts listPendingReviewItems()` 头部注释）。
import { NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import { listPendingReviewItems } from "../../../../lib/mock-knowledge-service";

export async function GET(): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  const data = listPendingReviewItems(caller);
  return NextResponse.json({ data });
}
