// `PATCH /org/members/:id` body — 《接口》§3.1 行3。
//
// 红线核对（《任务卡》禁止触碰清单第2条）：本 DTO 刻意不含 `status`/
// `passwordHash`（《接口》原文"body 为 Member 可写字段子集（不含
// status/passwordHash）"）——`status` 走独立端点 `PATCH
// /org/members/:id/status`（唯一状态写入入口），`passwordHash` 从不通过
// 任何 REST body 直接写入。
//
// `baseRole` 字段本 DTO 仍然声明、仍然接受合法枚举值（不在 DTO 层拒绝），
// 干事改 `baseRole` 的静默忽略发生在 `org.service.ts` 的角色白名单过滤
// 环节（红线："服务端白名单过滤，静默忽略而非报错"），不是本 DTO 的职责——
// 若在 DTO 层直接拒绝该字段，DH+ 角色也将无法修改 `baseRole`，与文档
// "DH+（全部字段）"矛盾。
import { IsEmail, IsIn, IsOptional, IsString } from "class-validator";
import type { MemberBaseRole, MemberDepartment } from "../entities/member.entity";

const DEPARTMENTS: MemberDepartment[] = ["photo", "video"];
const BASE_ROLES: MemberBaseRole[] = [
  "instructor",
  "chair",
  "department_head",
  "staff",
];

export class UpdateMemberDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  studentId?: string;

  @IsOptional()
  @IsString()
  grade?: string;

  @IsOptional()
  @IsString()
  major?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsIn(DEPARTMENTS)
  department?: MemberDepartment;

  @IsOptional()
  @IsIn(BASE_ROLES)
  baseRole?: MemberBaseRole;
}
