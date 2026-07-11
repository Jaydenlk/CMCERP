// `POST /equipment/borrow-records/:id/return` —— 《接口》§3.5 行10。
// 归还确认成功后 Equipment.status 回 available（trap-6：两套状态机唯一联动点之一，
// 真实联动逻辑见 `equipment.service.ts` `returnBorrowRecord()` →
// `applyEquipmentStatusTransition()`，本层不重复联动判断）。
//
// 【接线】fanout/equipment：薄代理转发真实 apps/api。权限（借用人本人或
// `DH+|+EM`）判断下沉真实服务层（R9：本层不重复判断），无 body。真实端点
// 返回 `{ borrowRecord }`，改写为既有页面消费的 `{ data }` 包络。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../../lib/real-session";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  try {
    const response = await fetchRealApi(`/equipment/borrow-records/${id}/return`, {
      method: "POST",
    });
    const body = (await forwardRealApiResponseBody(response)) as { borrowRecord?: unknown };
    if (!response.ok) {
      return NextResponse.json(body, { status: response.status });
    }
    return NextResponse.json({ data: body.borrowRecord }, { status: response.status });
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status },
      );
    }
    throw err;
  }
}
