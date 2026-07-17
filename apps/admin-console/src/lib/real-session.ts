// 真实会话层（docs/11-前端真api接线清单-2026-07-10.md §4.2 第2步 `lib/session.ts` 建议，
// 本项目内命名为 `real-session.ts` 以与既有 `mock-session.ts` 并存区分，不冲突、不覆盖）。
//
// 与 `mock-session.ts` 的关系：这是**新增的第二条鉴权路径**，服务于"试点迁移"任务
// （docs/11 §5 admin-console 推荐策略"route.ts 保留、改薄成代理层"）——route.ts 内部
// 判断走真实 JWT 还是 mock Cookie 二选一，两套并存、互不覆盖，全量迁移完成后
// `mock-session.ts` 整套才可删除（见 runbook）。
//
// 真实 JWT 存放位置：httpOnly Cookie `mh_real_jwt`（docs/11 §4.2 第2步推荐，避免浏览器
// JS 可读、降低 XSS 窃取风险）。route.ts 在服务端用 `cookies()` 读出后拼
// `Authorization: Bearer` 转发给真实 apps/api，浏览器侧全程不持有可读 JWT 明文。
//
// 本文件当前只覆盖"试点 2 路由"（equipment 列表）需要的最小面：读 token + 转发 fetch 封装 +
// 401 处理。尚未覆盖登录流程写入该 Cookie（登录页整体迁移是"剩余迁移"范围，见 runbook），
// 试点阶段该 Cookie 由 `scripts/dev-login-cookie` 类手工方式或直接携带
// `Authorization: Bearer` header 调用验证（见联调 runbook 第 0 步）。
import { cookies } from "next/headers";

export const REAL_SESSION_COOKIE_NAME = "mh_real_jwt";

/** 服务端读取当前请求携带的真实 JWT（若无则返回 null，调用方按未登录处理）。 */
export async function readRealJwt(): Promise<string | null> {
  const store = await cookies();
  return store.get(REAL_SESSION_COOKIE_NAME)?.value ?? null;
}

/**
 * 【接线】fanout/schedule 新增：从真实 JWT 的 `sub` claim 解出当前调用者
 * `memberId`，供需要"我自己是谁"的 route.ts 使用（例如 `GET /schedule/conflicts`
 * 的 `memberId` 是必填 query，前端页面查"我自己"的冲突时需要先知道自己的
 * memberId）。
 *
 * 这不是新增鉴权判断——只是读取已经放进 `Authorization: Bearer` 里、真实
 * `JwtStrategy.validate()` 本就用同一个 `sub` claim 算出 `req.user.memberId`
 * 的那份数据（`apps/api/src/modules/auth/strategies/jwt.strategy.ts`
 * `payload.sub` → `memberId`）。本函数只做 base64url payload 解码取值，不做
 * 签名/过期/黑名单校验（这三项校验职责仍完全在真实后端 `JwtAuthGuard`，
 * 本函数拿到的 memberId 仅用于拼 query 参数，最终请求仍经真实 Guard 二次
 * 校验，越权/过期 token 拼出的 query 一样会被真实端点拒绝，不构成绕过）。
 *
 * `GET /auth/me` 本身仍是 mock 路由（登录流程整体迁移不在本卡范围，见
 * docs/11 §4.2 第1点），这里不依赖它。
 */
export async function readRealJwtMemberId(): Promise<string | null> {
  const token = await readRealJwt();
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payloadJson = Buffer.from(parts[1]!, "base64url").toString("utf8");
    const payload = JSON.parse(payloadJson) as { sub?: unknown };
    return typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}

/** 真实 apps/api 的服务端内网 base url（docs/11 §4.2 第4步新增环境变量，见 .env.example）。 */
export function apiInternalBaseUrl(): string {
  const url = process.env.API_INTERNAL_BASE_URL ?? process.env.NEXT_PUBLIC_API_BASE_URL;
  if (!url) {
    throw new Error(
      "API_INTERNAL_BASE_URL（或 NEXT_PUBLIC_API_BASE_URL）未配置，无法转发到真实 apps/api，见 .env.example",
    );
  }
  return url;
}

export class RealApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "RealApiError";
  }
}

/**
 * route.ts 薄代理专用 fetch 封装：自动注入 `Authorization: Bearer <真JWT>`，
 * 转发到真实 apps/api（`API_INTERNAL_BASE_URL` + path），并统一处理鉴权失败。
 *
 * - 无 token（未登录）→ 抛 `RealApiError(401, "UNAUTHENTICATED", ...)`，调用方
 *   route.ts 据此返回《接口》§1.3 包络形状的 401 响应，与既有 mock 路由行为一致。
 * - 真实后端返回非 2xx → 原样透传其 `{error:{code,message}}` 包络与状态码
 *   （真实后端已保证该形状，见 `apps/api/src/modules/auth/http-error.util.ts`），
 *   不在这层加工/吞掉错误信息。
 */
export async function fetchRealApi(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const token = await readRealJwt();
  if (!token) {
    throw new RealApiError(401, "UNAUTHENTICATED", "登录状态过期了，重新登录一下");
  }

  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return fetch(`${apiInternalBaseUrl()}${path}`, {
    ...init,
    headers,
    cache: "no-store",
  });
}

/**
 * 转发真实 apps/api 响应给调用方 route.ts：透传状态码与响应体（真实后端已
 * 是《接口》§1.3 契约形状），不做额外包装，route.ts 只需 `return await
 * forwardRealApiResponse(await fetchRealApi(...))`。
 */
export async function forwardRealApiResponseBody(response: Response): Promise<unknown> {
  return response.json().catch(() => ({}));
}

/**
 * 【G56 landing 图片上传接线新增】route.ts 薄代理专用 fetch 封装的
 * multipart/form-data 版本——`POST /files`（真实 `files.controller.ts`
 * `FileInterceptor("file")`）需要 multipart 请求体，不能走 `fetchRealApi()`：
 * 那个函数对"body 存在且未显式设置 Content-Type"的请求硬编码补
 * `application/json`，会把 multipart 请求体错误标注成 JSON、破坏 boundary
 * 解析。这里反过来——完全不设置 Content-Type，交给 `fetch()`/undici 自己
 * 根据 `FormData` body 计算 `multipart/form-data; boundary=...`，手动设置
 * 反而会覆盖掉正确的 boundary。鉴权/401 处理与 `fetchRealApi()` 同一逻辑，
 * 因两者 Content-Type 分支互斥、参数化会污染 27+ 处既有 `fetchRealApi()`
 * 调用方的简单心智模型，故拆成独立函数而非给 `fetchRealApi()` 加开关参数。
 */
export async function fetchRealApiMultipart(path: string, formData: FormData): Promise<Response> {
  const token = await readRealJwt();
  if (!token) {
    throw new RealApiError(401, "UNAUTHENTICATED", "登录状态过期了，重新登录一下");
  }

  return fetch(`${apiInternalBaseUrl()}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: formData,
    cache: "no-store",
  });
}

// ---------------------------------------------------------------------
// 【B-AUTH 接线新增】Server Component 直读"当前真实登录成员"——
// `(dashboard)/layout.tsx`、`home/page.tsx` 此前用 `readMockSession()`
// 读 mock cookie 展示成员名/角色，B-AUTH 把这条路径切到真实
// `GET /auth/me`。与 `readRealJwtMemberId()`（只解 JWT payload 不校验）
// 不同，这里必须走 `fetchRealApi` 命中真实 `JwtAuthGuard` + `auth.service.ts
// #me`，拿到的是数据库当前状态（如角色被后台改过、账号被禁用）而非
// token 签发时的快照。
// ---------------------------------------------------------------------

/** 真实 `GET /auth/me` 响应体形状 —— 与 `apps/api/src/modules/auth/auth.service.ts#me` 一致。 */
export interface RealCurrentUser {
  member: {
    id: string;
    name: string;
    studentId: string;
    grade: string;
    major: string | null;
    phone: string;
    email: string | null;
    department: "photo" | "video";
    baseRole: "instructor" | "chair" | "department_head" | "staff";
    status: "active" | "departed";
    authProvider: "feishu" | "invite_code";
    createdAt: string;
    updatedAt: string;
  };
  roles: ("IC" | "DH" | "ST" | "+PL" | "+EM" | "+SA")[];
}

/**
 * 读取当前真实登录成员（Server Component 用）。无 token / token 失效 /
 * 真实后端非 2xx 时统一返回 `null`，调用方按未登录处理——不在这层伪造
 * 兜底身份（`proxy.ts` 已保证到达受保护路由时一定有某种会话 cookie，
 * 但真实 JWT 可能已过期/被拉黑，仍须真实请求验证，不能只信 cookie 存在）。
 */
export async function readRealCurrentUser(): Promise<RealCurrentUser | null> {
  try {
    const response = await fetchRealApi("/auth/me");
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as RealCurrentUser;
  } catch {
    return null;
  }
}

/** 《接口》§1.5 角色代码表 —— baseRole 到展示文案的映射（与 `mock-session.ts#roleLabelOf` 同一份文案表，供真实会话路径复用）。 */
export function realRoleLabelOf(baseRole: RealCurrentUser["member"]["baseRole"]): string {
  switch (baseRole) {
    case "instructor":
    case "chair":
      return "指导老师/主席";
    case "department_head":
      return "部长";
    case "staff":
      return "干事";
    default:
      return "成员";
  }
}
