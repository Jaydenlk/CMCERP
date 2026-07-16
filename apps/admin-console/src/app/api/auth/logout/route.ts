// `POST /auth/logout` —— 《接口》§2.1 行6（权限 `SELF`，真实端点挂
// `JwtAuthGuard`，需要 Bearer token）。
//
// 【B-AUTH 接线】真实 `AuthService#logout` 把当前 token 的 `jti` 拉黑
// （Redis TTL 到 token 原定过期时间），与 mock 版"直接删 Cookie"语义不同：
// 真实版即使浏览器仍持有旧 token，服务端也会拒绝（`TokenBlacklistService`），
// 是更强的失效保证。本层用 `fetchRealApi` 走标准 Bearer 转发（与其余
// 已迁移 SELF/DH+ 端点同一模式），成功与否都清除本地 `mh_real_jwt`
// Cookie——即使真实后端因故 500，浏览器侧也不再携带这个 token 发起后续
// 请求（纵深防御，不依赖单一层面的登出保证）。
import { NextResponse } from "next/server";
import {
  RealApiError,
  fetchRealApi,
  forwardRealApiResponseBody,
  REAL_SESSION_COOKIE_NAME,
} from "../../../../lib/real-session";

export async function POST(): Promise<NextResponse> {
  try {
    const upstream = await fetchRealApi("/auth/logout", { method: "POST" });
    const body = await forwardRealApiResponseBody(upstream);
    const response = NextResponse.json(body, { status: upstream.status });
    response.cookies.delete(REAL_SESSION_COOKIE_NAME);
    return response;
  } catch (err) {
    if (err instanceof RealApiError) {
      // 未登录（无 token）调用登出：视为已经是登出状态，成功语义幂等返回，
      // 不报错阻断——与 mock 版行为一致（mock 版无条件 200）。
      const response = NextResponse.json({ success: true }, { status: 200 });
      response.cookies.delete(REAL_SESSION_COOKIE_NAME);
      return response;
    }
    throw err;
  }
}
