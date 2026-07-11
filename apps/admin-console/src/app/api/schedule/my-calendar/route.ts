// `GET /schedule/my-calendar` —— 《接口》§3.9 行3。
//
// 【接线】fanout/schedule（docs/11 §5 admin-console 推荐策略）：route.ts 保留、内部实现
// 改为薄代理转发真实 apps/api，页面组件零改动。
//
// `simulateFeishuFailure` 曾是 mock 层演示参数（非契约字段），真实后端没有该 query
// 语义——飞书日历同步失败的降级行为由真实 `schedule.service.ts getMyCalendar()`
// 自身的 try/catch 决定（本地日程数据照常返回、`feishuSyncFailed: true` 如实展示，
// 不由前端参数触发/伪造），故本次迁移不再透传该参数，原样转发真实
// `rangeStart`/`rangeEnd` query。
//
// 真实后端挂了 `@VisibilityScope("SELF")`（仅本人），无 `mh_real_jwt` Cookie 时
// `fetchRealApi` 抛 401，与既有 mock 行为一致。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/schedule/my-calendar${search}`);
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
