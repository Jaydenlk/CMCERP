// `GET /org/timetable/slots` —— 《接口》§3.1.1 行4，权限 `SELF|DH+|+PL`（本组）。
// D1-TIMETABLE 交付物：admin-console"课表管理"页用本路由查看目标成员已提交
// 的占用时段（"空闲查询"——响应体本身是占用时段列表，空闲=这些区间之外的
// 时间，前端按周视图网格展示，不在这层伪造"空闲时段计算"）。
//
// 薄代理转发真实 apps/api，同 `api/org/members/route.ts` 既定模式：query 原样
// 透传（`memberId`/`weekday`/`startHour`/`endHour`，字段名与真实
// `ListTimetableSlotsQueryDto` 一致）。真实响应 `{data: TimetableSlotView[]}`
// 原样透传。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/org/timetable/slots${search}`);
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
