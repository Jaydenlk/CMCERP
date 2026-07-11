// `POST /equipment/borrow-records/:id/pickup` —— 《接口》§3.5 行9。
// 领用确认成功后 Equipment.status 联动 borrowed（trap-6：两套状态机唯一联动点之一，
// 真实联动逻辑见 `equipment.service.ts` `pickupBorrowRecord()` →
// `applyEquipmentStatusTransition()`，本层不重复联动判断）。
//
// 【接线】fanout/equipment：薄代理转发真实 apps/api。高价值设备缺
// 影像/签字 → 真实服务层 `VALIDATION_FAILED`（R9：状态机守卫 + 业务字段校验
// 全部下沉真实层，本层不重复判断）。body（`conditionPhotoAttachment`/
// `signatureAttachment`，均为 `string[]`，与真实 `PickupBorrowRecordDto` 同
// 形状）原样透传，当前 admin 页面尚无调用点（无行内操作 UI 挂到本端点），
// 空 body 时按真实 DTO 全选填语义处理。真实端点返回 `{ borrowRecord }`，
// 改写为既有页面消费的 `{ data }` 包络。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../../lib/real-session";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const payload = await request.json().catch(() => ({}));
  try {
    const response = await fetchRealApi(`/equipment/borrow-records/${id}/pickup`, {
      method: "POST",
      body: JSON.stringify(payload),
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
