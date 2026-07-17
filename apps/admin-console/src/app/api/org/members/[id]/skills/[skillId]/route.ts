// `DELETE /org/members/:memberId/skills/:skillId` —— 《接口》§3.1 行6，权限
// `SELF|DH+`。真实后端路径参数名为 `memberId`，本层动态段沿用父级目录已用
// 的 `[id]`（Next.js 要求同一 URL 深度的动态段名一致，`members/[id]/route.ts`
// 已占用 `id`），转发时按真实路径拼接，语义不变。
//
// 【D1-ORG 接线】薄代理转发真实 apps/api。真实端点用 `@HttpCode(HttpStatus.OK)`
// 覆盖默认 204，响应体 `{success:true}`，本层原样透传。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../../../lib/real-session";

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; skillId: string }> },
): Promise<NextResponse> {
  const { id, skillId } = await params;

  try {
    const response = await fetchRealApi(`/org/members/${id}/skills/${skillId}`, {
      method: "DELETE",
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
