// `GET /privacy/audit-self-check` —— 《接口》§3.12 行4，权限 `SELF`（任意
// 已登录成员均可访问，只返回 `targetMemberId=自己` 的审计记录）。
//
// 【D1-PRIVACY 接线】薄代理转发真实 apps/api。真实响应是裸数组 `AuditLog[]`，
// 原样透传。真实服务层对"越权查询记录缺失 justification"这一不变量违反场景
// 会抛出未包裹的原生 `Error`（非 `{error:{code,message}}` 信封，见
// `privacy.service.ts#getAuditSelfCheck()` 头部注释），本层不额外加工掩盖，
// 原样透传 NestJS 默认 500 响应体（真实场景下不应触发，属纵深防御断言）。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi("/privacy/audit-self-check");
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
