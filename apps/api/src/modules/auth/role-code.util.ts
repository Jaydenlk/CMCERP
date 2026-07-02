// 角色代码计算 — 《接口》§1.5 角色代码表。
// `GET /auth/me` 响应 `roles: RoleCode[]` 字段的唯一计算入口，供
// `auth.service.ts` 调用；纯函数、无副作用，方便单测覆盖各组合。
import { MemberBaseRole } from "../org/entities/member.entity";
import { RoleAssignmentType } from "../org/entities/role-assignment.entity";

/** 字面量与《接口》§1.5"代码"列完全一致，含固定角色三码与叠加角色三码（`+` 前缀是代码本身的一部分） */
export type RoleCode = "IC" | "DH" | "ST" | "+PL" | "+EM" | "+SA";

export function computeRoleCodes(
  member: { baseRole: MemberBaseRole },
  activeRoleAssignments: readonly { roleType: RoleAssignmentType }[],
): RoleCode[] {
  const codes: RoleCode[] = [];

  if (member.baseRole === "instructor" || member.baseRole === "chair") {
    codes.push("IC");
  } else if (member.baseRole === "department_head") {
    codes.push("DH");
  } else if (member.baseRole === "staff") {
    codes.push("ST");
  }

  for (const assignment of activeRoleAssignments) {
    if (assignment.roleType === "project_leader") {
      codes.push("+PL");
    } else if (assignment.roleType === "equipment_manager") {
      codes.push("+EM");
    } else if (assignment.roleType === "system_admin") {
      codes.push("+SA");
    }
  }

  return codes;
}
