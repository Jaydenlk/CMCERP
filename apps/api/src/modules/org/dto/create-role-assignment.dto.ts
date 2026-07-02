// `POST /org/role-assignments` body — 《接口》§3.1 行7，字段对齐
// 《数据模型》§2.3 `RoleAssignment`。
import { IsIn, IsOptional, IsUUID } from "class-validator";
import type { RoleAssignmentType } from "../entities/role-assignment.entity";

const ROLE_TYPES: RoleAssignmentType[] = [
  "project_leader",
  "equipment_manager",
  "system_admin",
];

export class CreateRoleAssignmentDto {
  @IsUUID()
  memberId!: string;

  @IsIn(ROLE_TYPES)
  roleType!: RoleAssignmentType;

  /** `roleType='project_leader'` 时必填，其余为空——跨字段规则由服务层校验 */
  @IsOptional()
  @IsUUID()
  scopeProjectId?: string;
}
