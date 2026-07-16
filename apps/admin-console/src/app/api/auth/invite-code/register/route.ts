// `POST /auth/invite-code/register` —— 《接口》§2.1 行4（权限 `PUBLIC`）。
//
// 【B-AUTH 接线】薄代理转发真实 apps/api，登录前入口不走 `fetchRealApi`
// （无需 Bearer）。真实 `AuthService#registerWithInviteCode` 成功时返回
// `{token, member}`，写入真实会话 Cookie `mh_real_jwt`（与 `feishu/callback`
// 一致，单轨，不写 mock 的 `mh_token`）。
//
// 【已知缺口，登记见 DELIVERY-B-AUTH.md】前端字段级必填/密码长度校验此前在
// 本 route.ts 内重复实现过一份（对齐 mock DTO），真实后端用
// `class-validator` + 控制器级 `ValidationPipe({whitelist:true,transform:true})`
// 做同等校验，但该校验失败走 Nest 默认异常形状
// `{statusCode,message,error}`，与本仓其余业务错误的
// `{error:{code,message}}` 包络（`http-error.util.ts`）不一致——`auth`
// 模块尚未接全局 Exception Filter 统一两者（非本卡范围，不擅自加后端全局
// 机制）。本层不再重复前端能自行拦掉的必填/长度校验（登录页
// `runClientValidation` 已挡住真实用户能触发的路径），原样透传真实响应；
// 若真触发到 ValidationPipe 形状，登录页 `registerData.error?.message`
// 取不到值会退化为通用文案而非崩溃，不算吞错。
import { NextRequest, NextResponse } from "next/server";
import { apiInternalBaseUrl, REAL_SESSION_COOKIE_NAME } from "../../../../../lib/real-session";

export async function POST(request: NextRequest): Promise<NextResponse> {
  const payload = await request.json().catch(() => ({}));

  const upstream = await fetch(`${apiInternalBaseUrl()}/auth/invite-code/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  const body = (await upstream.json().catch(() => ({}))) as { token?: string; member?: unknown };
  const response = NextResponse.json(body, { status: upstream.status });

  if (upstream.ok && typeof body.token === "string") {
    response.cookies.set(REAL_SESSION_COOKIE_NAME, body.token, {
      httpOnly: true,
      sameSite: "lax",
      // 波P⑤生产配置安全检查：见 ../dev-login/route.ts 同名字段注释——
      // 按 NODE_ENV 而非硬编码 true，兼容本地明文 HTTP 联调。
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 8,
    });
  }

  return response;
}
