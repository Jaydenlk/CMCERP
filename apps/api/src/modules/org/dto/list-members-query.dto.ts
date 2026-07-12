// `GET /org/members` query — 《接口》§3.1 行1。
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Min } from "class-validator";
import type { MemberDepartment, MemberStatus } from "../entities/member.entity";
import { SKILL_TAGS } from "./skill-tags.const";
import { ApiPropertyOptional } from "@nestjs/swagger";

const DEPARTMENTS: MemberDepartment[] = ["photo", "video"];
const STATUSES: MemberStatus[] = ["active", "on_leave", "dormant", "departed"];

export class ListMembersQueryDto {
  @ApiPropertyOptional({ enum: ["photo", "video"] })
  @IsOptional()
  @IsIn(DEPARTMENTS)
  department?: MemberDepartment;

  @ApiPropertyOptional({ enum: ["active", "on_leave", "dormant", "departed"] })
  @IsOptional()
  @IsIn(STATUSES)
  status?: MemberStatus;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsIn(SKILL_TAGS)
  skillTag?: string;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize?: number;
}
