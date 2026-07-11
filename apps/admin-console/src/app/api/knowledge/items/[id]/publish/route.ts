// `POST /knowledge/items/:id/publish` —— 《接口》§3.7 行4。
//
// 【knowledge 模块接线】route.ts 保留改薄代理，转发真实 apps/api（同
// `equipment/route.ts` 试点模式）。
//
// R9/权限红线：真实权限判断（"DH+（普通/重要文档通过后）| ST（仅普通文档）"，
// 及"重要文档 draft 状态下不能跳过审核直接发布"业务规则）完全在真实
// `knowledge.service.ts publishItem()` + `knowledge-publish.state-machine.ts`
// 状态机内完成，本文件只转发，不在前端重新判断/拦截、不绕过后端 Guard。
// **用户拍板"部长直发不审"**——真实后端已实现该权限表达式（DH+ 无条件可发布，
// 含重要文档"通过后"语义由状态机状态位保证），本文件不额外收紧或放宽。
//
// 响应形状：真实 `publishItem()` 已返回 `{data: saved}`（同 mock 契约），
// 原样透传，无需二次包装。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../../lib/real-session";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  try {
    const response = await fetchRealApi(`/knowledge/items/${id}/publish`, { method: "POST" });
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
