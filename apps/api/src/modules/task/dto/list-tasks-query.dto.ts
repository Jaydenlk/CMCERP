// `GET /tasks` query — 《接口》§3.2 行2。
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsUUID, Min } from "class-validator";
import type { TaskPriority, TaskStatus } from "../entities/task.entity";
import { ApiPropertyOptional } from "@nestjs/swagger";

const STATUSES: TaskStatus[] = [
  "pending_dispatch",
  "dispatched_pending_accept",
  "accepted_in_progress",
  "pending_review",
  "completed",
  "archived",
  "rejected",
  "reassigned",
  "timed_out",
  "cancelled",
  "reworking",
];
const PRIORITIES: TaskPriority[] = ["urgent", "high", "medium", "low"];

export class ListTasksQueryDto {
  @ApiPropertyOptional({ enum: ["pending_dispatch", "dispatched_pending_accept", "accepted_in_progress", "pending_review", "completed", "archived", "rejected", "reassigned", "timed_out", "cancelled", "reworking"] })
  @IsOptional()
  @IsIn(STATUSES)
  status?: TaskStatus;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  /**
   * 红线（《任务卡》T12"禁止触碰清单"第2条）：干事传入他人 id 时，查询层
   * 强制忽略本参数并仍按 self 过滤，不报错——见 `task.service.ts`
   * `listTasks()`。DH+/`+PL` 场景下本参数正常生效。
   */
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  assigneeId?: string;

  @ApiPropertyOptional({ enum: ["urgent", "high", "medium", "low"] })
  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: TaskPriority;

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
