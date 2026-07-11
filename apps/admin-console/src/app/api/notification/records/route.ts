// `GET /notification/records` —— 《接口》§3.10 行3，权限 `SELF`（仅自己收到的）。
//
// 【fanout/notification 接线】docs/11-前端真api接线清单-2026-07-10.md §2.1
// 登记为"缺口"：admin-console 此前无任何 mock route.ts 对应该真实端点，
// 本次新建为薄代理（无历史 mock 层可参考，直接对齐真实
// `notification.controller.ts` `listRecords()` 契约）。
//
// query 参数（`channel`/`status`/`from`/`to`/`recipientMemberId`/`page`/
// `pageSize`）与真实 `ListNotificationRecordsQueryDto` 字段名一致，本层
// 不做任何改写，原样透传 querystring 给真实后端做校验（`class-validator`）。
//
// 真实端点 `@VisibilityScope("SELF")`：显式传入的 `recipientMemberId` 若不
// 等于当前登录人自己，后端直接 403 `FORBIDDEN_ROLE`（不静默改写/忽略参数，
// 见 `list-notification-records-query.dto.ts` 头注释），R9 未绕过，本层不
// 做二次拦截/伪装。真实响应形状 `{data: NotificationRecord[], meta:
// {page,pageSize,total}}`，原样透传。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { search } = new URL(request.url);

  try {
    const response = await fetchRealApi(`/notification/records${search}`);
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
