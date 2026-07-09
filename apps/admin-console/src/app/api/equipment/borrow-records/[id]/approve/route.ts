// `POST /equipment/borrow-records/:id/approve` mock —— 《接口》§3.5 行6。
// trap-6 边界（任务卡硬约束）：低价值设备（无需审批）调用本接口 →
// `BUSINESS_RULE_REJECTED`，"这个设备是一键借还的，不需要审批"，由
// `mock-equipment-service.ts` `approveBorrowRecord()` 拦截，本 route 只负责
// 转译错误响应，不重复判断业务规则（单一职责）。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../../lib/mock-session";
import { MockEquipmentError, approveBorrowRecord } from "../../../../../../lib/mock-equipment-service";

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
  if (session.baseRole !== "department_head" && session.baseRole !== "chair") {
    return NextResponse.json(
      { error: { code: "FORBIDDEN", message: "只有部长或器材管理员可以审批借用申请" } },
      { status: 403 },
    );
  }
  const { id } = await params;
  try {
    const record = approveBorrowRecord(id, session.memberId);
    return NextResponse.json({ data: record });
  } catch (err) {
    if (err instanceof MockEquipmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
