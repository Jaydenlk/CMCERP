// `GET /org/members` query — 《接口》§3.1 行1。
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Min } from "class-validator";
import type { MemberDepartment, MemberStatus } from "../entities/member.entity";
import { SKILL_TAGS } from "./skill-tags.const";

const DEPARTMENTS: MemberDepartment[] = ["photo", "video"];
const STATUSES: MemberStatus[] = ["active", "on_leave", "dormant", "departed"];

export class ListMembersQueryDto {
  @IsOptional()
  @IsIn(DEPARTMENTS)
  department?: MemberDepartment;

  @IsOptional()
  @IsIn(STATUSES)
  status?: MemberStatus;

  @IsOptional()
  @IsIn(SKILL_TAGS)
  skillTag?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize?: number;
}
