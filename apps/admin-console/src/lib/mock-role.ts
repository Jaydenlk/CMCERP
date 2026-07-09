// 角色代码计算（mock 简化版）— 对应《接口》§1.5 角色代码表 / `role-code.util.ts`。
// 骨架阶段（T09）暂不含叠加角色；T22 增量：`+SA` 叠加角色纳入计算（贡献度权重
// 配置页硬约束"+SA"门槛），`+PL`/`+EM` 仍不在本任务范围内不计算（无消费方）。
import type { MockSessionPayload } from "./mock-session";

export type RoleCode = "IC" | "DH" | "ST" | "+SA";

export function computeMockRoleCodes(session: MockSessionPayload): RoleCode[] {
  const codes: RoleCode[] = [];
  if (session.baseRole === "instructor" || session.baseRole === "chair") {
    codes.push("IC");
  } else if (session.baseRole === "department_head") {
    codes.push("DH");
  } else {
    codes.push("ST");
  }
  if (session.isSystemAdmin) {
    codes.push("+SA");
  }
  return codes;
}

/** `DH+`（部长及以上，含 IC）判据 — 与《接口》§3.6 `DH+` 权限档一致。 */
export function isDHPlus(codes: RoleCode[]): boolean {
  return codes.includes("DH") || codes.includes("IC");
}

/** `+SA`（系统管理员叠加角色）判据 — 《接口》§3.6 `weight-config` 端点门槛。 */
export function isSystemAdmin(codes: RoleCode[]): boolean {
  return codes.includes("+SA");
}
