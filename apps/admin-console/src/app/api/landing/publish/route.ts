// `POST /landing/publish`（切换单一 published 指针）—— G56。
//
// 真实端点无请求体，只需转发 Bearer；权限同 `../route.ts` 头部注释
// （`@VisibilityScope("IC")`，越权由真实 `VisibilityGuard` 返回 403，本层
// 原样转发不重复判断）。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function POST(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi("/landing/publish", { method: "POST" });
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
