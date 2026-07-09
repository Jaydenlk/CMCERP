// `POST /equipment/borrow-records/:id/pickup` mock —— 《接口》§3.5 行8。
// 领用确认成功后 Equipment.status 联动 borrowed（trap-6：两套状态机唯一联动点之一，
// 详见 `mock-equipment-service.ts` `confirmPickup()` 头注释）。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../../../lib/mock-session";
import { MockEquipmentError, confirmPickup } from "../../../../../../lib/mock-equipment-service";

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
  try {
    const result = confirmPickup(id);
    return NextResponse.json({ data: result });
  } catch (err) {
    if (err instanceof MockEquipmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
