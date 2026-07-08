// `GET /recruitment/applications` query — 《接口》§3.11 行1：`status`/分页。
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Min } from "class-validator";
import type { RecruitmentApplicationStatus } from "../entities/recruitment-application.entity";

const STATUSES: RecruitmentApplicationStatus[] = [
  "submitted",
  "pending_review",
  "approved",
  "rejected",
  "onboarded",
];

export class ListApplicationsQueryDto {
  @IsOptional()
  @IsIn(STATUSES)
  status?: RecruitmentApplicationStatus;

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
