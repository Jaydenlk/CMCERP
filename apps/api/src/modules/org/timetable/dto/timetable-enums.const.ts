// `org/timetable/` 枚举常量表 — 供 DTO `@IsIn()` 校验复用，字面量集合逐字对齐
// 《数据模型》§3.1/§3.2 字段表，不在多处重复罗列同一枚举集合。
import type { Weekday, TimetableBusyType } from "../entities/timetable-slot.entity";
import type { TimetableSubmitChannel } from "../entities/timetable-submission.entity";

export type { Weekday, TimetableBusyType, TimetableSubmitChannel };

export const WEEKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const BUSY_TYPES: TimetableBusyType[] = ["class", "unavailable_other"];
export const SUBMIT_CHANNELS: TimetableSubmitChannel[] = [
  "bot_ocr",
  "dept_head_fill",
  "project_leader_fill",
  "admin_fill",
];
