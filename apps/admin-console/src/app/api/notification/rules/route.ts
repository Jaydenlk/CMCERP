// `GET /notification/rules` —— 《接口》§3.10 行1，权限 `+SA`。
//
// 【fanout/notification 接线】route.ts 保留、内部实现从"调
// mock-notification-service"改为"薄代理转发真实 apps/api"，页面组件
// （`notification-rules/page.tsx`）零改动——但真实 `listRules()`
// （`rules-engine.service.ts`）只返回裸 `NotificationRule[]`，不带
// `{data, smsProviderEnv}` 包络；页面硬约束（T38 SMS 提示）需要
// `smsProviderEnv` 字段，而该值来自 `.env SMS_PROVIDER`（同真实后端
// `resolveSmsProvider()` 读取的同一个环境变量，见
// `apps/api/src/modules/notification/channels/sms-adapter.interface.ts`），
// 不是前端发明的字段——本层在服务端直接读同一 `process.env.SMS_PROVIDER`
// 拼出该字段，不改后端逻辑、不新增契约、不新增假数据。
//
// 真实后端 `GET /notification/rules` 挂了 `JwtAuthGuard` + `VisibilityGuard`
// + `@VisibilityScope("+SA")`（R9：未绕过），非 +SA 角色收到真实 403
// `FORBIDDEN_ROLE`，直接透传给页面渲染拦截态。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

type SmsProviderEnv = "none" | "twilio" | "telnyx";

function resolveSmsProviderEnv(): SmsProviderEnv {
  const value = process.env.SMS_PROVIDER;
  return value === "twilio" || value === "telnyx" ? value : "none";
}

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi("/notification/rules");
    const body = await forwardRealApiResponseBody(response);
    if (response.status >= 400) {
      return NextResponse.json(body, { status: response.status });
    }
    // 真实响应是裸数组；页面期待 `{data, smsProviderEnv}`。
    return NextResponse.json({
      data: Array.isArray(body) ? body : [],
      smsProviderEnv: resolveSmsProviderEnv(),
    });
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
