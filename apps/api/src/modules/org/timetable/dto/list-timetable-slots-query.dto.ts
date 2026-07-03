// `GET /org/timetable/slots` query — 《接口》§3.1.1 行4（空闲查询）。
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from "class-validator";
import { WEEKDAYS } from "./timetable-enums.const";
import type { Weekday } from "./timetable-enums.const";

export class ListTimetableSlotsQueryDto {
  /** 缺省时默认查调用者本人（`SELF`），见服务层 `listSlots()` */
  @IsOptional()
  @IsUUID()
  memberId?: string;

  @IsOptional()
  @IsIn(WEEKDAYS)
  weekday?: Weekday;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(23)
  startHour?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(24)
  endHour?: number;
}
