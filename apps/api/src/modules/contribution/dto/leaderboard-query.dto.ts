// `GET /contribution/leaderboard` query — 《接口》§3.6 行2：部门/时间范围。
import { IsDateString, IsIn, IsOptional } from "class-validator";
import type { MemberDepartment } from "../../org/entities/member.entity";
import { ApiPropertyOptional } from "@nestjs/swagger";

const DEPARTMENTS: MemberDepartment[] = ["photo", "video"];

export class LeaderboardQueryDto {
  @ApiPropertyOptional({ enum: ["photo", "video"] })
  @IsOptional()
  @IsIn(DEPARTMENTS)
  department?: MemberDepartment;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsDateString()
  toDate?: string;
}
