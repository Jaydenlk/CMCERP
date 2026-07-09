// Mock 版 `schedule/` 业务逻辑 —— 契约对齐 `apps/api/src/modules/schedule/schedule.service.ts`
// （《接口》§3.9、PRD §4.11）。仅供 Next route handler
// （`src/app/api/schedule/**/route.ts`）调用。
//
// 硬约束核对：飞书日历同步失败时本地日程仍可查看，不因外部依赖阻断核心功能
// （《接口》§3.9 行3 异常测试要点，逐字对齐真实后端 `getMyCalendar()` 的
// try/catch 设计）——`getMyCalendar()` 支持 `simulateFeishuFailure` 参数用于
// Phase-2 走查演示该降级路径，默认不失败。
import {
  MOCK_DUTY_ROSTER,
  MOCK_MY_CALENDAR,
  MOCK_SCHEDULE_CONFLICTS_BY_MEMBER,
  type MockCalendarEntry,
  type MockDutyRosterEntry,
  type MockScheduleConflictHit,
} from "./mock-schedule-data";
import type { RoleCode } from "./mock-role";
import { isDHPlus } from "./mock-role";

export class MockScheduleError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }

  toBody(): { error: { code: string; message: string } } {
    return { error: { code: this.code, message: this.message } };
  }
}

export interface ScheduleCaller {
  memberId: string;
  roleCodes: RoleCode[];
}

// ---------------------------------------------------------------------
// POST /schedule/duty-roster（《接口》§3.9 行1，`DH+`）—— 智能排班生成
// ---------------------------------------------------------------------

export interface CreateDutyRosterInput {
  periodStart: string;
  periodEnd: string;
  candidateMemberIds?: string[];
}

export function createDutyRoster(
  caller: ScheduleCaller,
  dto: CreateDutyRosterInput,
): { entries: MockDutyRosterEntry[] } {
  if (!isDHPlus(caller.roleCodes)) {
    throw new MockScheduleError(403, "FORBIDDEN_ROLE", "这个操作需要更高权限，找部长或管理员处理一下");
  }
  if (!dto.periodStart || !dto.periodEnd) {
    throw new MockScheduleError(400, "VALIDATION_FAILED", "排班的起止时间还没填，写一下再提交");
  }
  if (new Date(dto.periodEnd).getTime() <= new Date(dto.periodStart).getTime()) {
    throw new MockScheduleError(400, "VALIDATION_FAILED", "排班结束时间必须晚于开始时间");
  }
  // mock 简化：直接返回固定花名册中落在候选范围内的条目，不重新生成——真实
  // 智能排班算法（自动规避课程冲突到小时）已在后端 T26 验证，本层职责是
  // "契约形状一致"，不重复实现排班算法（同 schedule-conflict-detector.ts
  // 头部注释既有原则：mock BFF 不重实现后端算法本体）。
  const candidateIds = dto.candidateMemberIds?.length
    ? dto.candidateMemberIds
    : [...new Set(MOCK_DUTY_ROSTER.map((e) => e.memberId))];
  const entries = MOCK_DUTY_ROSTER.filter((e) => candidateIds.includes(e.memberId));
  if (entries.length === 0) {
    throw new MockScheduleError(422, "BUSINESS_RULE_REJECTED", "这段时间大家都排不开，试试放宽范围？");
  }
  return { entries };
}

// ---------------------------------------------------------------------
// GET /schedule/duty-roster（《接口》§3.9 行2，`DH+`|`ST`(仅本人)）
// ---------------------------------------------------------------------

export interface ListDutyRosterQuery {
  memberId?: string;
  rangeStart?: string;
  rangeEnd?: string;
}

export function listDutyRoster(caller: ScheduleCaller, query: ListDutyRosterQuery): MockDutyRosterEntry[] {
  // 干事传入的 memberId 一律静默收窄为本人，同真实后端既有处理手法
  // （`schedule.service.ts listDutyRoster()` 头部注释"同 task.service.ts
  // listTasks() 对 assigneeId 越权参数的既有处理手法"）。
  const targetMemberId = isDHPlus(caller.roleCodes) ? query.memberId : caller.memberId;
  let rows = MOCK_DUTY_ROSTER.slice();
  if (targetMemberId) rows = rows.filter((r) => r.memberId === targetMemberId);
  if (query.rangeStart) {
    rows = rows.filter((r) => new Date(r.endAt).getTime() > new Date(query.rangeStart!).getTime());
  }
  if (query.rangeEnd) {
    rows = rows.filter((r) => new Date(r.startAt).getTime() < new Date(query.rangeEnd!).getTime());
  }
  return rows;
}

// ---------------------------------------------------------------------
// GET /schedule/my-calendar（《接口》§3.9 行3，`SELF`）
// ---------------------------------------------------------------------

export function getMyCalendar(
  caller: ScheduleCaller,
  simulateFeishuFailure: boolean,
): { data: MockCalendarEntry[]; feishuSyncFailed: boolean } {
  const localEntries =
    caller.memberId === "mock-member-staff-001"
      ? MOCK_MY_CALENDAR
      : MOCK_MY_CALENDAR.filter((e) => e.source !== "feishu");

  if (simulateFeishuFailure) {
    // 核心判据：飞书同步失败不阻断本地数据返回，仅标记 feishuSyncFailed。
    return { data: localEntries.filter((e) => e.source !== "feishu"), feishuSyncFailed: true };
  }
  return { data: localEntries, feishuSyncFailed: false };
}

// ---------------------------------------------------------------------
// GET /schedule/conflicts（《接口》§3.9 行4，`SELF`|`DH+`|`+PL`）
// ---------------------------------------------------------------------

export interface ScheduleConflictsQuery {
  memberId: string;
  startAt: string;
  endAt: string;
}

export function getScheduleConflicts(caller: ScheduleCaller, query: ScheduleConflictsQuery): MockScheduleConflictHit[] {
  if (query.memberId !== caller.memberId && !isDHPlus(caller.roleCodes)) {
    throw new MockScheduleError(403, "FORBIDDEN_VISIBILITY", "只能查自己的冲突情况");
  }
  if (!query.startAt || !query.endAt) {
    throw new MockScheduleError(400, "VALIDATION_FAILED", "查询的起止时间还没填，写一下再提交");
  }
  if (new Date(query.endAt).getTime() <= new Date(query.startAt).getTime()) {
    throw new MockScheduleError(400, "VALIDATION_FAILED", "结束时间必须晚于开始时间");
  }
  return MOCK_SCHEDULE_CONFLICTS_BY_MEMBER[query.memberId] ?? [];
}
