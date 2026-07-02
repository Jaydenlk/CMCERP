// `GET /org/role-assignments` query — 《接口》§3.1 行9。
import { IsIn, IsOptional, IsUUID } from "class-validator";
import type { RoleAssignmentType } from "../entities/role-assignment.entity";

const ROLE_TYPES: RoleAssignmentType[] = [
  "project_leader",
  "equipment_manager",
  "system_admin",
];

export class ListRoleAssignmentsQueryDto {
  @IsOptional()
  @IsUUID()
  memberId?: string;

  @IsOptional()
  @IsIn(ROLE_TYPES)
  roleType?: RoleAssignmentType;

  /** 前端传扁平 query string，字面量 `"true"`/`"false"`，服务层自行解析 */
  @IsOptional()
  @IsIn(["true", "false"])
  activeOnly?: string;
}
