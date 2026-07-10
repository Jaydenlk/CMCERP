// `POST /tasks/:id/review` —— 《接口》§3.2 行10。
//
// 【fanout/task 接线】薄代理转发真实 apps/api。页面组件（`tasks/[id]/page.tsx`
// handleReview()）请求体形状 `{decision, comment?}` 与真实 `ReviewTaskDto` 一致
// （`extendDeadline` 可选字段页面当前未使用，真实端点默认按未传处理，不影响）。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const body = await request.json().catch(() => ({}));

  try {
    const response = await fetchRealApi(`/tasks/${id}/review`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    const responseBody = await forwardRealApiResponseBody(response);
    return NextResponse.json(responseBody, { status: response.status });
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
