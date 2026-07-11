// `POST /equipment/borrow-records/:id/approve` —— 《接口》§3.5 行7。
//
// 【接线】fanout/equipment：薄代理转发真实 apps/api。trap-6 边界（低价值设备
// 无需审批调用本接口 → `BUSINESS_RULE_REJECTED`）与角色权限（`DH+|+EM`）判断
// 全部下沉到真实 `equipment.service.ts` `approveBorrowRecord()` + VisibilityGuard，
// 本层不重复判断（R9：不在薄代理层伪造权限）。真实端点返回
// `{ borrowRecord }`，改写为既有页面消费的 `{ data }` 包络。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../../lib/real-session";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  try {
    const response = await fetchRealApi(`/equipment/borrow-records/${id}/approve`, {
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
