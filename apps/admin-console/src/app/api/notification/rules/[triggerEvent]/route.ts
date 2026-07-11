// `PATCH /notification/rules/:triggerEvent` —— 《接口》§3.10 行2，权限 `+SA`。
//
// 【fanout/notification 接线】薄代理转发真实 apps/api。真实
// `updateRule()`（`rules-engine.service.ts`）返回裸 `NotificationRule`
// 对象；页面（`notification-rules/page.tsx` `handleSave()`）读
// `body.data.updatedAt`，故本层保持 `{data: rule}` 包络，不改页面代码。
// 请求体形状与真实 `UpdateNotificationRuleDto` 一致（四字段：
// recipientRoleScope/channelsInOrder/quietHoursRespected/aggregationMode），
// 页面已按此形状拼 body，零改动直接透传。
//
// 真实端点挂 `JwtAuthGuard` + `VisibilityGuard` + `@VisibilityScope("+SA")`
// （R9：未绕过）；`triggerEvent` 非法时真实后端返回 400
// `VALIDATION_FAILED`，同样透传。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../../lib/real-session";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ triggerEvent: string }> },
): Promise<NextResponse> {
  const { triggerEvent } = await params;
  const body = await request.json().catch(() => ({}));

  try {
    const response = await fetchRealApi(`/notification/rules/${triggerEvent}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
    const responseBody = await forwardRealApiResponseBody(response);
    if (response.status >= 400) {
      return NextResponse.json(responseBody, { status: response.status });
    }
    // 真实响应是裸 NotificationRule；页面期待 `{data: rule}`。
    return NextResponse.json({ data: responseBody }, { status: response.status });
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
