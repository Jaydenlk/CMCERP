// `GET /contribution/leaderboard` query — 《接口》§3.6 行2：部门/时间范围。
import { IsDateString, IsIn, IsOptional } from "class-validator";
import type { MemberDepartment } from "../../org/entities/member.entity";

const DEPARTMENTS: MemberDepartment[] = ["photo", "video"];

export class LeaderboardQueryDto {
  @IsOptional()
  @IsIn(DEPARTMENTS)
  department?: MemberDepartment;

  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @IsOptional()
  @IsDateString()
  toDate?: string;
}
