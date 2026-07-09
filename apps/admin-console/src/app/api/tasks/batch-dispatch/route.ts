// 批量派发提交 mock —— 《架构》§4.3。再次校验 token（防止页面停留期间 token
// 被消费/过期，同一次性 token 语义），通过后逐条派发并消费 token。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { batchDispatch, consumeBatchToken, validateBatchToken } from "../../../../lib/mock-task-service";

export async function POST(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const body = await request.json().catch(() => ({}));
  const { token, taskIds, method, inviteeMemberId, role } = body ?? {};

  const validation = validateBatchToken(token ?? "");
  if (!validation.valid) {
    return NextResponse.json(
      { error: { code: "STATE_TRANSITION_ILLEGAL", message: "链接已失效" } },
      { status: 409 },
    );
  }

  const targetIds: string[] = Array.isArray(taskIds) && taskIds.length > 0 ? taskIds : (validation.taskIds ?? []);
  const result = batchDispatch(targetIds, { method: method ?? "direct_assign", inviteeMemberId, role }, session.memberId);
  consumeBatchToken(token);

  return NextResponse.json({ data: result });
}
