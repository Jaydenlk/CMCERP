// Mock 固定数据 — 对应《接口》§3.9 排班与日程四个端点响应形状，字段集合与
// `apps/api/src/modules/schedule/{entities/duty-roster-entry.entity,schedule.service}.ts`
// 对齐（同 `mock-dashboard-data.ts` 头部注释既有先例：独立登记聚合结果，不
// 反向改动 T14/T21 已交付的原始任务/设备数据集）。
//
// 成员 id 复用 `mock-contribution-data.ts`/`mock-knowledge-data.ts` 的既有花名册。
export type MockWeekday = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";

export const WEEKDAY_LABEL: Record<MockWeekday, string> = {
  sun: "周日",
  mon: "周一",
  tue: "周二",
  wed: "周三",
  thu: "周四",
  fri: "周五",
  sat: "周六",
};

export const WEEKDAY_ORDER: MockWeekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export interface MockDutyRosterEntry {
  id: string;
  memberId: string;
  memberName: string;
  startAt: string;
  endAt: string;
  requiresManualReview: boolean;
}

/** 值班/活动排班段——覆盖本周与下周，供周/月视图切换演示。 */
export const MOCK_DUTY_ROSTER: MockDutyRosterEntry[] = [
  {
    id: "roster-001",
    memberId: "mock-member-staff-001",
    memberName: "陈干事",
    startAt: "2026-07-13T02:00:00.000Z",
    endAt: "2026-07-13T10:00:00.000Z",
    requiresManualReview: false,
  },
  {
    id: "roster-002",
    memberId: "mock-member-staff-002",
    memberName: "刘干事",
    startAt: "2026-07-14T02:00:00.000Z",
    endAt: "2026-07-14T10:00:00.000Z",
    requiresManualReview: false,
  },
  {
    id: "roster-003",
    memberId: "mock-member-staff-003",
    memberName: "赵干事",
    startAt: "2026-07-15T06:00:00.000Z",
    endAt: "2026-07-15T14:00:00.000Z",
    // 该成员当前课表存在 unconfirmed 提交，参与排班需人工二次核实
    // （PRD §4.11/《接口》§3.9 行1 异常测试要点）。
    requiresManualReview: true,
  },
  {
    id: "roster-004",
    memberId: "mock-member-staff-001",
    memberName: "陈干事",
    startAt: "2026-07-20T02:00:00.000Z",
    endAt: "2026-07-20T10:00:00.000Z",
    requiresManualReview: false,
  },
];

export interface MockCalendarEntry {
  source: "duty_roster" | "task_occupied" | "feishu";
  title: string;
  startAt: string;
  endAt: string;
}

/** `mock-member-staff-001`（陈干事）个人日程——值班段+任务占用+飞书日历三个来源混排。 */
export const MOCK_MY_CALENDAR: MockCalendarEntry[] = [
  {
    source: "duty_roster",
    title: "值班/活动排班",
    startAt: "2026-07-13T02:00:00.000Z",
    endAt: "2026-07-13T10:00:00.000Z",
  },
  {
    source: "task_occupied",
    title: "校友返校活动跟拍",
    startAt: "2026-07-11T06:00:00.000Z",
    endAt: "2026-07-11T10:00:00.000Z",
  },
  {
    source: "feishu",
    title: "部门例会",
    startAt: "2026-07-14T01:00:00.000Z",
    endAt: "2026-07-14T02:00:00.000Z",
  },
];

export type MockScheduleConflictHit =
  | { type: "course"; weekday: MockWeekday; startHour: number; endHour: number; unconfirmed: boolean }
  | { type: "task"; taskId: string; taskTitle: string; startAt: string; endAt: string }
  | {
      type: "equipment";
      borrowRecordId: string;
      equipmentId: string;
      equipmentName: string;
      requestedStartAt: string;
      requestedEndAt: string;
    };

/**
 * 按 `memberId` 登记固定冲突检测结果——三类冲突同时存在的场景
 * （`mock-member-staff-003`，赵干事）供《接口》§3.9 行4"全部列出而非只报
 * 第一个"回归断言复用。
 */
export const MOCK_SCHEDULE_CONFLICTS_BY_MEMBER: Record<string, MockScheduleConflictHit[]> = {
  "mock-member-staff-003": [
    { type: "course", weekday: "tue", startHour: 14, endHour: 16, unconfirmed: true },
    {
      type: "task",
      taskId: "dash-task-overdue-001",
      taskTitle: "校友返校活动跟拍",
      startAt: "2026-07-14T06:00:00.000Z",
      endAt: "2026-07-14T09:00:00.000Z",
    },
    {
      type: "equipment",
      borrowRecordId: "borrow-conflict-001",
      equipmentId: "equip-stabilizer-001",
      equipmentName: "如影 S 稳定器",
      requestedStartAt: "2026-07-14T05:00:00.000Z",
      requestedEndAt: "2026-07-14T08:00:00.000Z",
    },
  ],
  "mock-member-staff-001": [],
};
