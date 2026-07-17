// org/timetable/ 模块前端类型与展示文案映射 —— D1-TIMETABLE 交付物。
// 字段/枚举逐字对齐真实后端，见：
// `apps/api/src/modules/org/timetable/entities/timetable-slot.entity.ts`
// `apps/api/src/modules/org/timetable/entities/timetable-submission.entity.ts`
// `apps/api/src/modules/org/timetable/dto/timetable-enums.const.ts`
// D1-TIMETABLE 是全新页面（0 mock 历史），本文件不带 "mock-" 前缀（同 D1-ORG
// `org-types.ts` 先例）。

export type TimetableWeekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type TimetableBusyType = "class" | "unavailable_other";
export type TimetableSubmitChannel =
  | "bot_ocr"
  | "dept_head_fill"
  | "project_leader_fill"
  | "admin_fill";
/** `corrected` 未出现在状态机可达迁移图中（见后端实体文件头注释），本类型
 * 仍 1:1 对齐字段取值范围，仅在展示态兜底不出现的取值，不做守卫层假设。 */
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

/** `GET /org/timetable/slots` 响应体 `data[]` 单条真实形状。`unconfirmed` 由
 * 服务层对每条记录显式计算（《数据模型》§3.2.1 判据），非 `confirmed` 状态
 * 恒为 `true`——但 `pending_confirmation`/`flagged_incorrect` 两态在本字段上
 * 无法区分，见页面头部注释"已知缺口"。 */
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

export const SUBMIT_CHANNEL_LABEL: Record<TimetableSubmitChannel, string> = {
  bot_ocr: "发截图给 Bot",
  dept_head_fill: "部长代填",
  project_leader_fill: "项目组长代填",
  admin_fill: "管理员代填",
};

/** admin-console"课表管理"页仅代表"代填"场景可选的三个渠道——`bot_ocr`
 * 语义是"成员本人发截图给 Bot"（《数据模型》§3.2"发截图给Bot/部长代填/组长
 * 代填/管理员发Bot"），docs\12 §7.2 把"拍照上传"分给 mobile-portal 成员自助
 * 入口，本页（部长/项目组长/管理员代填）不重复实现一套上传，故下拉仅提供
 * 另外三个"代填"语义渠道，字段取值本身未做任何收窄（后端仍接受 bot_ocr）。 */
export const DELEGATE_SUBMIT_CHANNELS: TimetableSubmitChannel[] = [
  "dept_head_fill",
  "project_leader_fill",
  "admin_fill",
];

export const CONFIRM_STATUS_LABEL: Record<TimetableConfirmStatus, string> = {
  pending_confirmation: "待本人确认",
  confirmed: "已确认",
  flagged_incorrect: "已被标记有误",
  corrected: "已修正",
};

export function formatHourRange(startHour: number, endHour: number): string {
  return `${String(startHour).padStart(2, "0")}:00–${String(endHour).padStart(2, "0")}:00`;
}
