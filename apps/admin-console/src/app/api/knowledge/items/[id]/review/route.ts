// `POST /knowledge/items/:id/review` —— 《接口》§3.7 行5。
//
// 【knowledge 模块接线】route.ts 保留改薄代理，转发真实 apps/api（同
// `equipment/route.ts` 试点模式）。
//
// R9/权限红线："DH+" 审核权限判断（`assertReviewer()`）与状态机合法性
// （必须处于 `pending_review` 才能审）完全在真实 `knowledge.service.ts
// reviewItem()` + 状态机内完成，本文件只转发请求体（`{decision}`），不在
// 前端重新判断/拦截、不绕过后端 Guard，不在前端藏字段。
//
// 响应形状：真实 `reviewItem()` 已返回 `{data: saved}`（同 mock 契约），
// 原样透传，无需二次包装。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../../lib/real-session";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const payload = await request.text();

  try {
    const response = await fetchRealApi(`/knowledge/items/${id}/review`, {
      method: "POST",
      body: payload,
    });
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
