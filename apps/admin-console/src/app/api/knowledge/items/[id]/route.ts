// `GET /knowledge/items/:id` mock —— 《接口》§3.7 行2："无权查看指定 draft → 403"。
//
// 忠实性红线（任务卡 T27 硬约束）：本路由的 403 判定完全委托给
// `mock-knowledge-service.ts` 的 `getKnowledgeItemById()`（逐字对齐真实后端
// `knowledge.service.ts canView()`），本文件不做任何额外的前端权限判断。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../../lib/mock-role";
import { getKnowledgeItemById, MockKnowledgeError } from "../../../../../lib/mock-knowledge-service";

export async function GET(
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
    const item = getKnowledgeItemById(caller, id);
    return NextResponse.json({ data: item });
  } catch (err) {
    if (err instanceof MockKnowledgeError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
