// `GET /org/members` —— 《接口》§3.1 行1，权限 `ST|DH+`（登录成员均可访问，
// 干事视角返回打码/精简字段，DH+ 视角返回完整字段，由真实后端
// `org.service.ts#listMembers()` 按调用者角色选择响应形状，本层不做二次判断）。
//
// 【D1-ORG 接线】薄代理转发真实 apps/api，同 `equipment/route.ts` 既定模式：
// route.ts 保留、内部实现转发真实端点，query 透传（`department`/`status`/
// `skillTag`/`page`/`pageSize`，字段名与真实 `ListMembersQueryDto` 一致）。
// 真实响应已是 `{data, meta:{page,pageSize,total}}` 形状，原样透传。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/org/members${search}`);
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
