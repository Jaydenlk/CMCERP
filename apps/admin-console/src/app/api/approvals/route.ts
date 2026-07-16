// `GET /approvals` mock —— 待审批看板聚合视图（见 `mock-task-service.ts`
// `listPendingApprovals()` 头部注释：真实后端只读端点按单一 subjectId 查询，
// 看板场景由本聚合视图在 mock 层模拟"逐条任务判断是否待审核"，不发明后端
// 未提供的写操作）。
import { NextResponse } from "next/server";
import { readMockSession } from "../../../lib/mock-session";
import { listPendingApprovals } from "../../../lib/mock-task-service";
import { assertApprovalBoard } from "../../../lib/bff-contracts/approvals";
import { BffContractError, contractErrorBody, internalErrorBody } from "../../../lib/bff-contracts/common";

export async function GET(): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  try {
    return NextResponse.json(assertApprovalBoard({ data: listPendingApprovals() }));
  } catch (err) {
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
