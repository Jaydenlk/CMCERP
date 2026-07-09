// `POST /equipment/borrow-records/:id/reject` mock —— 《接口》§3.5 行7。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../../lib/mock-session";
import { MockEquipmentError, rejectBorrowRecord } from "../../../../../../lib/mock-equipment-service";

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
  const body = await request.json().catch(() => ({}));
  try {
    const record = rejectBorrowRecord(id, body.reason);
    return NextResponse.json({ data: record });
  } catch (err) {
    if (err instanceof MockEquipmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
