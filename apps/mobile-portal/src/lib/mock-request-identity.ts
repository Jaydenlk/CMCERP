// 请求身份解析（mock 层）——真实后端由 `Authorization: Bearer <JWT>` 解析出当前成员，
// 骨架阶段 mobile-portal 的登录态落地在 sessionStorage（T10 既有决定，见 `lib/session.ts`
// 注释"骨架阶段用 sessionStorage 落地登录态"），route handler 运行在服务端读不到
// sessionStorage，故约定客户端 fetch 时携带 `X-Mock-Member-Id` 头透传当前登录成员 id
// （对齐《接口》§1.2 请求头约定表的"自定义 Header 透传"精神，仅限本 mock 层使用，
// 真实鉴权接入时整体替换为 JWT 解析，调用方 fetch 封装签名不变）。
import type { NextRequest } from "next/server";

const MOCK_MEMBER_HEADER = "x-mock-member-id";

export function memberIdFromRequest(request: NextRequest): string | null {
  return request.headers.get(MOCK_MEMBER_HEADER);
}

export { MOCK_MEMBER_HEADER };
