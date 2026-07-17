// org/timetable/ 模块前端类型与展示文案映射 —— D1-TIMETABLE 交付物（mobile-portal
// 独立信息架构，R7：两端不得共用组件/类型模块，本文件与
// `apps/admin-console/src/lib/timetable-types.ts` 字段定义同源但各自维护一份）。
// 字段/枚举逐字对齐真实后端，见：
// `apps/api/src/modules/org/timetable/entities/timetable-slot.entity.ts`
// `apps/api/src/modules/org/timetable/entities/timetable-submission.entity.ts`

export type TimetableWeekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type TimetableBusyType = "class" | "unavailable_other";
export type TimetableSubmitChannel =
  | "bot_ocr"
  | "dept_head_fill"
  | "project_leader_fill"
  | "admin_fill";
export type TimetableConfirmStatus =
  | "pending_confirmation"
  | "confirmed"
  | "flagged_incorrect"
  | "corrected";

/** `POST /org/timetable/submissions`、`PATCH .../confirm`、`PATCH .../flag-incorrect`
 * 响应体内 `submission` 字段真实形状（`timetable.service.ts#toSubmissionView()`）。 */
export interface TimetableSubmissionView {
  id: string;
  memberId: string;
  submitChannel: TimetableSubmitChannel;
  submittedByMemberId: string | null;
  confirmStatus: TimetableConfirmStatus;
  confirmedByMemberId: string | null;
  confirmedAt: string | null;
  correctionNote: string | null;
}

/** `GET /org/timetable/slots` 响应体 `data[]` 单条真实形状。 */
export interface TimetableSlotView {
  id: string;
  memberId: string;
  submissionId: string;
  weekday: TimetableWeekday;
  startHour: number;
  endHour: number;
  busyType: TimetableBusyType;
  label: string | null;
  unconfirmed: boolean;
}

export const WEEKDAY_ORDER: TimetableWeekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export const WEEKDAY_LABEL: Record<TimetableWeekday, string> = {
  mon: "周一",
  tue: "周二",
  wed: "周三",
  thu: "周四",
  fri: "周五",
  sat: "周六",
  sun: "周日",
};

export const BUSY_TYPE_LABEL: Record<TimetableBusyType, string> = {
  class: "上课",
  unavailable_other: "其它不可用",
};

export const CONFIRM_STATUS_LABEL: Record<TimetableConfirmStatus, string> = {
  pending_confirmation: "待确认",
  confirmed: "已确认",
  flagged_incorrect: "已标记有误",
  corrected: "已修正",
};

export function formatHourRange(startHour: number, endHour: number): string {
  return `${String(startHour).padStart(2, "0")}:00–${String(endHour).padStart(2, "0")}:00`;
}
