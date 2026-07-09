// 开发期 mock 会话工具 — [待EXT2/待真实后端联调]。
//
// 背景（T09 侦察段核实）：`apps/api` 已在 T03 落地 `auth/` 模块真实业务逻辑
// （见 `apps/api/src/modules/auth/auth.service.ts`），但该模块依赖真实
// PostgreSQL `DataSource` 装配，本任务的开发/Playwright 验收环境未装配数据源，
// 无法启动 `apps/api` 联调（任务卡 T09 指示："后端 API 不可起（无 DataSource
// 装配）→ 用 Next route handler 或 MSW mock API 响应"）。
//
// 本文件与 `mock-auth-data.ts`/`mock-auth-service.ts` 共同构成该 mock 层，
// 契约结构（成功响应/错误响应形状、字段名）逐一对齐《接口》§2.1 与
// `apps/api/src/modules/auth/*` 现有真实实现，真实后端接入后本目录整体可删除，
// 不影响页面组件（组件只依赖 fetch 到的 JSON 形状，不依赖 mock 内部实现）。
//
// `mh_token` 的值不是真实 JWT——只是一段 base64url 编码的 JSON，仅用于本地
// 开发态"记住登录态"，任何生产代码不得复用此编码方式。
import { cookies } from "next/headers";

export const SESSION_COOKIE_NAME = "mh_token";

export interface MockSessionPayload {
  memberId: string;
  name: string;
  baseRole: "instructor" | "chair" | "department_head" | "staff";
  department: "photo" | "video";
  /**
   * `+SA`（系统管理员）叠加角色标记 — T22 增量字段。真实后端里 `+SA` 来自
   * `RoleAssignment(roleType='system_admin')` 独立于 `baseRole`（《接口》§1.5
   * 角色代码表，`role-code.util.ts` 第29-31行），本 mock 简化为会话上的布尔位，
   * 不建立独立的 mock `RoleAssignment` 表——契约结果一致（`roles` 数组里是否含
   * `+SA`），仅内部表示简化，不影响页面消费方判断逻辑。
   */
  isSystemAdmin?: boolean;
}

export function encodeMockToken(payload: MockSessionPayload): string {
  const json = JSON.stringify(payload);
  return `mock.${Buffer.from(json, "utf-8").toString("base64url")}`;
}

export function decodeMockToken(token: string | undefined | null): MockSessionPayload | null {
  if (!token || !token.startsWith("mock.")) {
    return null;
  }
  try {
    const raw = Buffer.from(token.slice("mock.".length), "base64url").toString("utf-8");
    const parsed = JSON.parse(raw) as MockSessionPayload;
    if (!parsed.memberId || !parsed.name || !parsed.baseRole) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** 供 Server Component（如首页占位）直接读取当前登录态，避免多一次内部 fetch 往返。 */
export async function readMockSession(): Promise<MockSessionPayload | null> {
  const store = await cookies();
  return decodeMockToken(store.get(SESSION_COOKIE_NAME)?.value);
}

/** 《接口》§1.5 角色代码表 —— baseRole 到展示文案的映射（仅本任务首页占位使用）。 */
export function roleLabelOf(baseRole: MockSessionPayload["baseRole"]): string {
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
