// `GET /recruitment/applications` query — 《接口》§3.11 行1：`status`/分页。
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Min } from "class-validator";
import type { RecruitmentApplicationStatus } from "../entities/recruitment-application.entity";
import { ApiPropertyOptional } from "@nestjs/swagger";

const STATUSES: RecruitmentApplicationStatus[] = [
  "submitted",
  "pending_review",
  "approved",
  "rejected",
  "onboarded",
];

export class ListApplicationsQueryDto {
  @ApiPropertyOptional({ enum: ["submitted", "pending_review", "approved", "rejected", "onboarded"] })
  @IsOptional()
  @IsIn(STATUSES)
  status?: RecruitmentApplicationStatus;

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
