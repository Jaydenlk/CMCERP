// `GET /recruitment/applications` —— 《接口》§3.11 行1。
//
// 【接线】波B-RECRUIT：薄代理转发真实 apps/api（`recruitment.controller.ts`
// `listApplications`，权限 `DH+`）。真实响应 `{ data, meta: { page, pageSize,
// total, lastSyncedAt } }` 已是页面消费的形状，原样透传。异常测试要点
// （同步延迟/失败仍返回上次成功同步数据+`lastSyncedAt`）由真实端点保证
// （纯读库，见 `recruitment.service.ts listApplications()` 头部注释）。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/recruitment/applications${search}`);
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
