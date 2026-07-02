// 角色代码计算（mock 简化版）— 对应《接口》§1.5 角色代码表 / `role-code.util.ts`。
// 骨架阶段暂不含叠加角色（`+PL`/`+EM`/`+SA`，依赖 `RoleAssignment` 真实数据），
// 仅计算固定角色三码，供首页占位展示。
import type { MockSessionPayload } from "./mock-session";

export type RoleCode = "IC" | "DH" | "ST";

export function computeMockRoleCodes(baseRole: MockSessionPayload["baseRole"]): RoleCode[] {
  if (baseRole === "instructor" || baseRole === "chair") {
    return ["IC"];
  }
  if (baseRole === "department_head") {
    return ["DH"];
  }
  return ["ST"];
}
