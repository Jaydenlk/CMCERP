// `GET /notification/escalations` —— 《接口》§3.10 行4，权限 `DH+`。
//
// 【fanout/notification 接线】docs/11-前端真api接线清单-2026-07-10.md §2.1
// 登记为"缺口"：admin-console 此前无任何 mock route.ts 对应该真实端点，
// 本次新建为薄代理（无历史 mock 层可参考，直接对齐真实
// `escalation.service.ts` `listEscalations()` 契约，无 query 参数）。
//
// 真实端点 `@VisibilityScope("DH+")`（部长及以上，比 rules 的 `+SA` 更宽，
// 比 SELF 更窄），非 DH+ 角色收到真实 403 `FORBIDDEN_ROLE`，R9 未绕过。
// 真实响应形状是裸 `EscalationRecord[]`（`escalationRepo.find()` 直接
// 返回，无分页/无包络），原样透传，不额外包装。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi("/notification/escalations");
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
