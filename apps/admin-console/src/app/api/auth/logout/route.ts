// `POST /auth/logout` mock — 《接口》§2.1 行 6。真实实现将 token 拉黑（Redis），
// mock 环境无 Redis，直接清除 Cookie 效果等价（前端不再持有可用会话）。
import { NextResponse } from "next/server";
import { SESSION_COOKIE_NAME } from "../../../../lib/mock-session";

export function POST(): NextResponse {
  const response = NextResponse.json({ success: true });
  response.cookies.delete(SESSION_COOKIE_NAME);
  return response;
}
