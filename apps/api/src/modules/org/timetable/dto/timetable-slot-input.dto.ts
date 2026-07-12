// `POST /org/timetable/submissions` body 内嵌课表时段项 — 《数据模型》§3.1
// `TimetableSlot` 字段子集（`memberId`/`submissionId` 由服务层从上下文注入，
// 不由调用方传入，避免客户端伪造归属）。
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from "class-validator";
import type { TimetableBusyType, Weekday } from "./timetable-enums.const";
import { BUSY_TYPES, WEEKDAYS } from "./timetable-enums.const";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class TimetableSlotInputDto {
  @ApiProperty({ enum: WEEKDAYS })
  @IsIn(WEEKDAYS)
  weekday!: Weekday;

  /** 0-23 */
  @ApiProperty({ type: Number })
  @IsInt()
  @Min(0)
  @Max(23)
  startHour!: number;

  /** 1-24，且大于 `startHour`（跨字段规则由服务层校验） */
  @ApiProperty({ type: Number })
  @IsInt()
  @Min(1)
  @Max(24)
  endHour!: number;

  @ApiProperty({ enum: BUSY_TYPES })
  @IsIn(BUSY_TYPES)
  busyType!: TimetableBusyType;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  label?: string;
}
