// `GET /equipment/borrow-records` + `POST /equipment/borrow-records` ——
// 《接口》§3.5 行10/行6。
//
// 【接线】fanout/equipment：薄代理转发真实 apps/api。
// - GET：真实端点已按 caller 角色做 `SELF`/`DH+`/`+EM` 可见性收窄
//   （`equipment.service.ts` `listBorrowRecords()`），响应已是
//   `{ data: BorrowRecord[] }` 形状，原样透传，权限判断完全交给真实
//   VisibilityGuard + 服务层（R9：不在这层重复/伪造权限判断）。
// - POST：真实端点返回 `{ borrowRecord: BorrowRecord }`（`equipment.service.ts`
//   `createBorrowRecord()`），字段名与既有页面消费的 `{ data: MockBorrowRecord }`
//   包络不一致——本层做最小 key 改写（`borrowRecord` → `data`），不改真实
//   apps/api（不擅动后端契约）。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);
  try {
    const response = await fetchRealApi(`/equipment/borrow-records${search}`);
    const body = await forwardRealApiResponseBody(response);
    return NextResponse.json(body, { status: response.status });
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

export async function POST(request: NextRequest): Promise<NextResponse> {
  const payload = await request.json().catch(() => ({}));
  try {
    const response = await fetchRealApi("/equipment/borrow-records", {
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
