// `GET /equipment/approvals` mock —— 借还审批队列聚合视图（同 `mock-task-service.ts`
// `listPendingApprovals()` 思路，真实后端只读端点按单一 subjectId 查询，看板场景
// 由前端对 `GET /equipment/borrow-records?status=pending_approval` 结果聚合，
// mock 层直接暴露聚合视图便于页面消费，不发明后端未提供的持久化聚合端点）。
import { NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { listPendingBorrowApprovals } from "../../../../lib/mock-equipment-service";

export async function GET(): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  if (session.baseRole !== "department_head" && session.baseRole !== "chair") {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: "只有部长或器材管理员可以查看借还审批队列" } },
      { status: 403 },
    );
  }
  return NextResponse.json({ data: listPendingBorrowApprovals() });
}
