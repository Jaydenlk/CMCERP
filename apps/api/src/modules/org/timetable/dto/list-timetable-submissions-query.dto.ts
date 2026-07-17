// `GET /org/timetable/submissions` query — G63 补丁（docs/14 §4 G63 行）：
// 补齐 `TimetableSubmission` 唯一的读端点。两个既有缺口的解法：
// ①"只传照片没时段的提交 POST 之后再也找不到了（不可寻址）"——本端点
//   直接列 `TimetableSubmission` 行（不像 `GET /org/timetable/slots` 那样
//   只能通过关联的 `TimetableSlot` 间接查到），每行都带 `id`，前端可据此
//   寻址单条提交。
// ②"`unconfirmed` 布尔分不清 pending_confirmation 与 flagged_incorrect
//   两态"——本端点的 `confirmStatus` 过滤参数直接暴露真实状态机取值（非
//   坍缩布尔），前端可用 `?confirmStatus=flagged_incorrect` 单独取出"已标记
//   有误"的提交，与 pending_confirmation 区分开。
//
// query 参数与分页字段形状照抄 `../../dto/list-members-query.dto.ts`
// （`page`/`pageSize` 同款 `@IsInt() @Min(1)`），服务层分页判据也照抄
// `org.service.ts#listMembers()` 的 `DEFAULT_PAGE_SIZE`/`MAX_PAGE_SIZE`
// 常量与截断逻辑，本仓既有分页模式统一，不新造一套。
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsUUID, Min } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { CONFIRM_STATUSES } from "./timetable-enums.const";
import type { TimetableConfirmStatus } from "./timetable-enums.const";

export class ListTimetableSubmissionsQueryDto {
  /** 缺省时默认查调用者本人（`SELF`），见服务层 `listSubmissions()` */
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  memberId?: string;

  @ApiPropertyOptional({ enum: CONFIRM_STATUSES })
  @IsOptional()
  @IsIn(CONFIRM_STATUSES)
  confirmStatus?: TimetableConfirmStatus;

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
