// `schedule/schedule-conflict-detector.ts` — 纯函数冲突判定核心，供
// `schedule.service.ts` 的 `GET /schedule/conflicts`（《接口》§3.9 行4：课程/
// 其他任务/设备三重冲突检测，逐项返回而非只报第一个）与
// `POST /schedule/duty-roster`（智能排班自动规避课程冲突到小时）复用。
//
// 设计对齐既有先例（`../task/task.service.ts`
// `hasConfirmedTimetableConflict()`/`hasActiveConflict()`，`Task` 实体只有
// `shootStartAt` 单点时间戳、无结束时间字段，既有代码把"任务占用"判定为
// "落在同一小时/同一时刻"而非区间重叠）：
// - 课程冲突：`TimetableSlot` 本身是 `[startHour, endHour)` 到小时的区间，
//   与待检查窗口按小时逐一比对（区间×区间，同 equipment 域半开区间语义）。
// - 任务冲突：数据源是 `AvailabilityOverride(overrideType='task_occupied')`
//   （《数据模型》§3.3"临时状态叠加"，PRD §4.1"已被某任务占用"，系统在任务
//   派发时自动写入——写入时机不在本任务范围，见 `schedule.service.ts`
//   `getConflicts()` 方法头注释"侦察发现"），该记录本身是显式
//   `[startAt, endAt)` 区间，故与设备冲突同样按半开区间重叠比对，不再退化
//   为单点比较。
// - 设备冲突：复用 `../equipment/conflict-detector.ts` 的半开区间重叠语义。
//
// 纯函数、无 DB 访问、无 NestJS 依赖（同 `../equipment/conflict-detector.ts`
// 设计原则），既有记录由调用方（service 层）查询后以纯数据形式传入。
import type { Weekday } from "../org/timetable/entities/timetable-slot.entity";

function windowsOverlap(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart.getTime() < bEnd.getTime() && bStart.getTime() < aEnd.getTime();
}

/** `Date` → `TimetableSlot.weekday` 字面量（UTC 口径，与仓库既有 `task.service.ts WEEKDAY_BY_JS_DAY` 同一映射）。 */
const WEEKDAY_BY_UTC_DAY: readonly Weekday[] = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
];

export function dateToWeekday(date: Date): Weekday {
  return WEEKDAY_BY_UTC_DAY[date.getUTCDay()]!;
}

// ---------------------------------------------------------------------
// 课程冲突（对齐 `TimetableSlot`，到小时比对）
// ---------------------------------------------------------------------

export interface CourseSlotForConflictCheck {
  weekday: Weekday;
  startHour: number;
  endHour: number;
  /** 对应 `TimetableSubmission.confirmStatus != 'confirmed'`，见《数据模型》§3.2.1 判据。 */
  unconfirmed: boolean;
}

export interface CourseConflictHit {
  type: "course";
  weekday: Weekday;
  startHour: number;
  endHour: number;
  unconfirmed: boolean;
}

/**
 * 课程冲突到小时比对——待检查窗口 `[checkStart, checkEnd)` 逐个覆盖到的
 * 自然日，与该成员当周课表时段 `[startHour, endHour)`（同一 `weekday`）
 * 是否重叠。跨天窗口按每一个覆盖到的 `weekday` 各自与当天被窗口覆盖的
 * 小时区间比对，逐条返回而非合并去重（配合《接口》§3.9 行4"全部列出"判据）。
 */
export function detectCourseConflicts(
  slots: readonly CourseSlotForConflictCheck[],
  checkStart: Date,
  checkEnd: Date,
): CourseConflictHit[] {
  const hits: CourseConflictHit[] = [];
  const cursor = new Date(
    Date.UTC(checkStart.getUTCFullYear(), checkStart.getUTCMonth(), checkStart.getUTCDate()),
  );
  while (cursor.getTime() < checkEnd.getTime()) {
    const dayStart = new Date(cursor);
    const dayEnd = new Date(cursor);
    dayEnd.setUTCDate(dayEnd.getUTCDate() + 1);
    const windowStartOnDay = checkStart.getTime() > dayStart.getTime() ? checkStart : dayStart;
    const windowEndOnDay = checkEnd.getTime() < dayEnd.getTime() ? checkEnd : dayEnd;
    const weekday = dateToWeekday(dayStart);
    const startHour = windowStartOnDay.getUTCHours();
    const spansToEndOfDay = windowEndOnDay.getTime() >= dayEnd.getTime();
    const endHour = spansToEndOfDay
      ? 24
      : Math.max(
          windowEndOnDay.getUTCHours() + (windowEndOnDay.getUTCMinutes() > 0 ? 1 : 0),
          startHour + 1,
        );

    for (const slot of slots) {
      if (slot.weekday !== weekday) continue;
      if (slot.startHour < endHour && startHour < slot.endHour) {
        hits.push({
          type: "course",
          weekday: slot.weekday,
          startHour: slot.startHour,
          endHour: slot.endHour,
          unconfirmed: slot.unconfirmed,
        });
      }
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return hits;
}

// ---------------------------------------------------------------------
// 任务冲突（数据源 `AvailabilityOverride(overrideType='task_occupied')`，
// 显式 `[startAt, endAt)` 区间，半开区间重叠比对）
// ---------------------------------------------------------------------

export interface TaskOccupancyForConflictCheck {
  taskId: string;
  taskTitle: string;
  startAt: Date;
  endAt: Date;
}

export interface TaskConflictHit {
  type: "task";
  taskId: string;
  taskTitle: string;
  startAt: Date;
  endAt: Date;
}

export function detectTaskConflicts(
  occupancies: readonly TaskOccupancyForConflictCheck[],
  checkStart: Date,
  checkEnd: Date,
): TaskConflictHit[] {
  return occupancies
    .filter((occ) => windowsOverlap(occ.startAt, occ.endAt, checkStart, checkEnd))
    .map((occ) => ({
      type: "task" as const,
      taskId: occ.taskId,
      taskTitle: occ.taskTitle,
      startAt: occ.startAt,
      endAt: occ.endAt,
    }));
}

// ---------------------------------------------------------------------
// 设备冲突（复用 `../equipment/conflict-detector.ts` 同等语义，此处描述
// "该成员名下借用记录与待检查窗口重叠"，用于排班/日程视角而非借用申请视角）
// ---------------------------------------------------------------------

export interface EquipmentBorrowForConflictCheck {
  borrowRecordId: string;
  equipmentId: string;
  equipmentName: string;
  requestedStartAt: Date;
  requestedEndAt: Date;
}

export interface EquipmentConflictHit {
  type: "equipment";
  borrowRecordId: string;
  equipmentId: string;
  equipmentName: string;
  requestedStartAt: Date;
  requestedEndAt: Date;
}

export function detectEquipmentConflicts(
  borrowRecords: readonly EquipmentBorrowForConflictCheck[],
  checkStart: Date,
  checkEnd: Date,
): EquipmentConflictHit[] {
  return borrowRecords
    .filter((rec) => windowsOverlap(rec.requestedStartAt, rec.requestedEndAt, checkStart, checkEnd))
    .map((rec) => ({
      type: "equipment" as const,
      borrowRecordId: rec.borrowRecordId,
      equipmentId: rec.equipmentId,
      equipmentName: rec.equipmentName,
      requestedStartAt: rec.requestedStartAt,
      requestedEndAt: rec.requestedEndAt,
    }));
}

export type ScheduleConflictHit = CourseConflictHit | TaskConflictHit | EquipmentConflictHit;

/**
 * 《接口》§3.9 行4 判据（机械可判定）：三类冲突同时存在时全部列出而非只报
 * 第一个——本函数把三个独立检测结果的数组直接拼接返回，任何一路存在多条
 * 命中也不去重/截断，调用方（`schedule.service.ts` `getConflicts()`）据此
 * 直接返回给客户端，回归测试断言返回数组长度。
 */
export function detectAllScheduleConflicts(input: {
  courseSlots: readonly CourseSlotForConflictCheck[];
  taskOccupancies: readonly TaskOccupancyForConflictCheck[];
  equipmentBorrows: readonly EquipmentBorrowForConflictCheck[];
  checkStart: Date;
  checkEnd: Date;
}): ScheduleConflictHit[] {
  return [
    ...detectCourseConflicts(input.courseSlots, input.checkStart, input.checkEnd),
    ...detectTaskConflicts(input.taskOccupancies, input.checkStart, input.checkEnd),
    ...detectEquipmentConflicts(input.equipmentBorrows, input.checkStart, input.checkEnd),
  ];
}
