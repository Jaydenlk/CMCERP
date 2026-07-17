// `POST /org/members/:id/skills` —— 《接口》§3.1 行5，权限 `SELF|DH+`。
//
// 【D1-ORG 接线】薄代理转发真实 apps/api，同目录 `[skillId]/route.ts` 处理
// 删除。真实响应 `{skill: MemberSkill}`，原样透传。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../../lib/real-session";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const payload = await request.json().catch(() => ({}));

  try {
    const response = await fetchRealApi(`/org/members/${id}/skills`, {
      method: "POST",
      body: JSON.stringify(payload),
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
