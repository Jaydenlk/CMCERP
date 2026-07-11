// `POST /equipment/borrow-records/:id/reject` —— 《接口》§3.5 行8。
//
// 【接线】fanout/equipment：薄代理转发真实 apps/api，同 `../approve/route.ts`
// 同一模式。角色权限（`DH+|+EM`）判断下沉到真实 `equipment.service.ts`
// `rejectBorrowRecord()` + VisibilityGuard，本层不重复判断（R9）。真实端点
// 返回 `{ borrowRecord }`，改写为既有页面消费的 `{ data }` 包络。body
// `{ reason }` 原样透传（真实 `RejectBorrowRecordDto` 同形状）。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../../lib/real-session";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const payload = await request.json().catch(() => ({}));
  try {
    const response = await fetchRealApi(`/equipment/borrow-records/${id}/reject`, {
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
