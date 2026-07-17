// `GET /landing`（当前 draft + published）+ `PATCH /landing`（编辑区块建新
// revision）—— G56（`docs\17` G56 行）：landing 内容管理后端早已建好
// （LAND-1，已合 dev），但 admin-console 里连一个薄代理 route.ts 都没有，
// 主席/指导老师没地方点。本文件照抄 §3 已定型模式（`api/privacy/retention-config/route.ts`
// / `api/contribution/weight-config/[dimension]/route.ts`）：`fetchRealApi`
// 转发 Bearer，原样透传真实响应体与状态码，不加工/不吞错。
//
// 权限对齐：真实 `landing.controller.ts` 三个方法全部 `@VisibilityScope("IC")`
// （精确 token 匹配 instructor/chair，同 announcement 模块判据），本层不重复
// 判断——越权请求由真实 `VisibilityGuard` 返回 403，本层原样转发。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../lib/real-session";

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi("/landing");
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

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  const body = await request.json().catch(() => ({}));

  try {
    const response = await fetchRealApi("/landing", {
      method: "PATCH",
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
