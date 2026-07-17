// `org/timetable/` 枚举常量表 — 供 DTO `@IsIn()` 校验复用，字面量集合逐字对齐
// 《数据模型》§3.1/§3.2 字段表，不在多处重复罗列同一枚举集合。
import type { Weekday, TimetableBusyType } from "../entities/timetable-slot.entity";
import type {
  TimetableConfirmStatus,
  TimetableSubmitChannel,
} from "../entities/timetable-submission.entity";

export type { Weekday, TimetableBusyType, TimetableSubmitChannel, TimetableConfirmStatus };

export const WEEKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const BUSY_TYPES: TimetableBusyType[] = ["class", "unavailable_other"];
export const SUBMIT_CHANNELS: TimetableSubmitChannel[] = [
  "bot_ocr",
  "dept_head_fill",
  "project_leader_fill",
  "admin_fill",
];
// G63：`GET /org/timetable/submissions` 状态过滤参数取值集合，逐字对齐
// `TimetableSubmission.confirmStatus` 实体列 `enum` 定义（含 `corrected`，
// 该值虽不在状态机可达迁移图内，但字段类型允许写入，见
// `timetable-confirm-status.state-machine.ts` 头部注释），确保过滤参数与
// 字段实际可能取值 1:1 对齐，不遗漏任何真实状态。
export const CONFIRM_STATUSES: TimetableConfirmStatus[] = [
  "pending_confirmation",
  "confirmed",
  "flagged_incorrect",
  "corrected",
];
