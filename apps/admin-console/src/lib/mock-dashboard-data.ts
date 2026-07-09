// Mock 固定数据 — 对应《接口》§3.8 数据看板四个只读聚合端点的响应形状，
// 字段集合与 `apps/api/src/modules/dashboard/dashboard.service.ts` 返回结构
// 逐一对齐（`taskOverview`/`memberWorkload`/`projectProgress`/
// `equipmentUsage`/`contributionLeaderboard`/`anomalies`）。
//
// 独立数据集说明：本模块不直接复用 `mock-task-data.ts`/`mock-equipment-data.ts`
// 的原始行（那两份数据集覆盖场景较窄，任务总数仅 4 条，不足以演示"逾期/
// 待派发/待审核"异常预警与人员负载热力的真实分布），改为按真实后端
// `dashboard.service.ts` 的聚合结果形状直接登记 mock 聚合值（同
// `mock-contribution-data.ts` 头部注释"重新声明一份补齐字段而不是反向改动
// 已交付文件"的既有先例，避免为了看板一个页面反过来改动 T14/T21 已交付的
// 任务/设备原始数据集）。
import type { TaskStatus } from "./mock-task-types";
import type { EquipmentStatus } from "./mock-equipment-types";

// ---------------------------------------------------------------------
// GET /dashboard/overview（《接口》§3.8 行1）
// ---------------------------------------------------------------------

export const MOCK_TASK_STATUS_COUNTS: Record<TaskStatus, number> = {
  pending_dispatch: 3,
  dispatched_pending_accept: 2,
  accepted_in_progress: 5,
  pending_review: 4,
  completed: 18,
  archived: 12,
  rejected: 1,
  reassigned: 1,
  timed_out: 1,
  cancelled: 2,
  reworking: 2,
};

export interface MockMemberWorkload {
  memberId: string;
  memberName: string;
  activeTaskCount: number;
}

export const MOCK_MEMBER_WORKLOAD: MockMemberWorkload[] = [
  { memberId: "mock-member-staff-001", memberName: "陈干事", activeTaskCount: 5 },
  { memberId: "mock-member-staff-002", memberName: "刘干事", activeTaskCount: 3 },
  { memberId: "mock-member-staff-003", memberName: "赵干事", activeTaskCount: 2 },
  { memberId: "mock-member-feishu-001", memberName: "王部长", activeTaskCount: 1 },
];

export interface MockProjectProgress {
  projectId: string;
  name: string;
  status: string;
  completedRatio: number;
}

export const MOCK_PROJECT_PROGRESS: MockProjectProgress[] = [
  { projectId: "proj-001", name: "毕业季专题项目组", status: "active", completedRatio: 0.62 },
  { projectId: "proj-002", name: "迎新晚会拍摄组", status: "active", completedRatio: 0.35 },
  { projectId: "proj-003", name: "校运会报道组", status: "closed", completedRatio: 1 },
];

export const MOCK_EQUIPMENT_STATUS_COUNTS: Record<EquipmentStatus, number> = {
  available: 14,
  borrowed: 6,
  maintenance: 2,
  retired: 1,
  reserved: 1,
};

export interface MockContributionRankRow {
  memberId: string;
  memberName: string;
  totalScore: number;
}

export const MOCK_CONTRIBUTION_LEADERBOARD: MockContributionRankRow[] = [
  { memberId: "mock-member-staff-001", memberName: "陈干事", totalScore: 128.5 },
  { memberId: "mock-member-staff-002", memberName: "刘干事", totalScore: 96.0 },
  { memberId: "mock-member-staff-003", memberName: "赵干事", totalScore: 74.5 },
  { memberId: "mock-member-feishu-001", memberName: "王部长", totalScore: 40.0 },
];

/**
 * 异常预警明细行——支撑"点击跳转对应任务列表"交互（任务卡 T27 正常流程
 * step②③），字段刻意贴近 `mock-task-data.ts MockTask` 的最小可展示子集，
 * 但作为看板聚合层自有数据（非直接复用原始任务行，理由见文件头注释）。
 */
export interface MockAnomalyTaskRef {
  id: string;
  taskNo: string;
  title: string;
  deliverableDeadline: string;
  status: TaskStatus;
}

export const MOCK_OVERDUE_TASKS: MockAnomalyTaskRef[] = [
  {
    id: "dash-task-overdue-001",
    taskNo: "T20260625003",
    title: "校友返校活动跟拍",
    deliverableDeadline: "2026-06-30T15:00:00.000Z",
    status: "accepted_in_progress",
  },
  {
    id: "dash-task-overdue-002",
    taskNo: "T20260628002",
    title: "社团纳新宣传片初剪",
    deliverableDeadline: "2026-07-05T15:00:00.000Z",
    status: "reworking",
  },
];

export const MOCK_PENDING_DISPATCH_TASKS: MockAnomalyTaskRef[] = [
  {
    id: "dash-task-dispatch-001",
    taskNo: "T20260709001",
    title: "迎新晚会预热海报拍摄",
    deliverableDeadline: "2026-07-12T15:00:00.000Z",
    status: "pending_dispatch",
  },
  {
    id: "dash-task-dispatch-002",
    taskNo: "T20260709002",
    title: "毕业季专题外景补拍",
    deliverableDeadline: "2026-07-14T15:00:00.000Z",
    status: "pending_dispatch",
  },
  {
    id: "dash-task-dispatch-003",
    taskNo: "T20260709003",
    title: "校运会开幕式公差摄影",
    deliverableDeadline: "2026-07-11T09:00:00.000Z",
    status: "pending_dispatch",
  },
];

export const MOCK_PENDING_REVIEW_TASKS: MockAnomalyTaskRef[] = [
  {
    id: "dash-task-review-001",
    taskNo: "T20260703004",
    title: "毕业季主视觉短片精修交付",
    deliverableDeadline: "2026-07-09T12:00:00.000Z",
    status: "pending_review",
  },
  {
    id: "dash-task-review-002",
    taskNo: "T20260704005",
    title: "社团招新公众号图文",
    deliverableDeadline: "2026-07-10T12:00:00.000Z",
    status: "pending_review",
  },
  {
    id: "dash-task-review-003",
    taskNo: "T20260705006",
    title: "毕业季航拍花絮剪辑",
    deliverableDeadline: "2026-07-10T18:00:00.000Z",
    status: "pending_review",
  },
  {
    id: "dash-task-review-004",
    taskNo: "T20260706007",
    title: "教师节专题采访片",
    deliverableDeadline: "2026-07-11T18:00:00.000Z",
    status: "pending_review",
  },
];

// ---------------------------------------------------------------------
// GET /dashboard/me（《接口》§3.8 行3）—— 干事视角"仅看自己"
// ---------------------------------------------------------------------

export interface MockMyDashboardTask {
  id: string;
  taskNo: string;
  title: string;
  status: TaskStatus;
  progressStage: string;
  deliverableDeadline: string;
}

export const MOCK_MY_DASHBOARD_BY_MEMBER: Record<
  string,
  {
    tasks: MockMyDashboardTask[];
    contribution: { total: number; entries: number };
    equipment: Array<{ id: string; equipmentName: string; status: string }>;
    schedule: Array<{ weekday: number; startHour: number; endHour: number }>;
  }
> = {
  "mock-member-staff-001": {
    tasks: [
      {
        id: "dash-task-review-001",
        taskNo: "T20260703004",
        title: "毕业季主视觉短片精修交付",
        status: "pending_review",
        progressStage: "delivery",
        deliverableDeadline: "2026-07-09T12:00:00.000Z",
      },
      {
        id: "dash-task-overdue-001",
        taskNo: "T20260625003",
        title: "校友返校活动跟拍",
        status: "accepted_in_progress",
        progressStage: "shooting",
        deliverableDeadline: "2026-06-30T15:00:00.000Z",
      },
    ],
    contribution: { total: 128.5, entries: 9 },
    equipment: [{ id: "borrow-001", equipmentName: "佳能 R5 机身", status: "picked_up" }],
    schedule: [
      { weekday: 2, startHour: 14, endHour: 17 },
      { weekday: 5, startHour: 9, endHour: 12 },
    ],
  },
};
