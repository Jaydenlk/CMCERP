// `GET /schedule/conflicts` —— 《接口》§3.9 行4。
//
// 【接线】fanout/schedule（docs/11 §5 admin-console 推荐策略）：route.ts 保留、内部实现
// 改为薄代理转发真实 apps/api，页面组件零改动。
//
// 真实 `ScheduleConflictsQueryDto.memberId` 为必填（`@IsUUID()`）。本代理层保留
// "调用方不传 memberId 时默认查自己"这一既有便利行为（旧 mock 路由同款语义），
// 但取值来源改为真实 JWT `sub` claim（`readRealJwtMemberId()`，见
// `lib/real-session.ts` 头部注释），不是伪造字段——真实 `JwtStrategy` 本就用同一
// claim 算出 `req.user.memberId`。若调用方显式传了 `memberId`，原样透传，不覆盖。
//
// R9 核对：真实 `schedule.service.ts getConflicts()` 对 `memberId !== callerId` 且
// 调用者非 `DH+`/`+PL` 时抛 `forbiddenVisibility()`（403 FORBIDDEN_VISIBILITY），
// 本代理层不做二次权限判断、不吞真实响应，越权查询按真实 Guard 结果原样透传
// （包括本层补的"默认查自己"分支——该分支查询目标恒等于 caller 自己，不可能
// 触发越权判断，不构成绕过）。
import { NextRequest, NextResponse } from "next/server";
import {
  RealApiError,
  fetchRealApi,
  forwardRealApiResponseBody,
  readRealJwtMemberId,
} from "../../../../lib/real-session";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const params = new URLSearchParams(new URL(request.url).search);

  try {
    if (!params.get("memberId")) {
      const selfMemberId = await readRealJwtMemberId();
      if (selfMemberId) {
        params.set("memberId", selfMemberId);
      }
    }
    const response = await fetchRealApi(`/schedule/conflicts?${params.toString()}`);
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
