// `GET /announcements` query — 分页 1..100（卡文《接口契约》行2）。
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, Min } from "class-validator";
import type { AnnouncementStatus } from "../entities/announcement.entity";

const STATUSES: AnnouncementStatus[] = ["DRAFT", "PUBLISHED", "ARCHIVED"];

export class ListAnnouncementsQueryDto {
  @IsOptional()
  @IsIn(STATUSES)
  status?: AnnouncementStatus;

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
