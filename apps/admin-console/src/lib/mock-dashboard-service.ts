// Mock 版 `dashboard/` 业务逻辑 —— 契约对齐 `apps/api/src/modules/dashboard/dashboard.service.ts`
// （《接口》§3.8、PRD §4.10）。仅供 Next route handler
// （`src/app/api/dashboard/**/route.ts`）调用，不得被页面组件直接引用。
//
// 硬约束（任务卡 T27 逐字）："数据看板页面为只读聚合展示（对齐 T25'不写业务
// 数据'边界），禁止在本页面新增任何写业务数据的表单/按钮"——本文件全程只有
// 读函数，不含任何写入 mock 数组的逻辑（对照真实后端 `dashboard.service.ts`
// 头部注释"全程只调用各仓储的 find/findOneBy 读方法"同一红线）。
import {
  MOCK_CONTRIBUTION_LEADERBOARD,
  MOCK_EQUIPMENT_STATUS_COUNTS,
  MOCK_MEMBER_WORKLOAD,
  MOCK_MY_DASHBOARD_BY_MEMBER,
  MOCK_OVERDUE_TASKS,
  MOCK_PENDING_DISPATCH_TASKS,
  MOCK_PENDING_REVIEW_TASKS,
  MOCK_PROJECT_PROGRESS,
  MOCK_TASK_STATUS_COUNTS,
  type MockAnomalyTaskRef,
} from "./mock-dashboard-data";
import type { RoleCode } from "./mock-role";
import { isDHPlus } from "./mock-role";

export class MockDashboardError extends Error {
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

export interface DashboardCaller {
  memberId: string;
  roleCodes: RoleCode[];
}

// ---------------------------------------------------------------------
// GET /dashboard/overview（《接口》§3.8 行1，`DH+`）
// ---------------------------------------------------------------------

export type DashboardRange = "week" | "month" | "semester";

export interface DashboardOverview {
  range: DashboardRange;
  taskOverview: typeof MOCK_TASK_STATUS_COUNTS;
  memberWorkload: typeof MOCK_MEMBER_WORKLOAD;
  projectProgress: typeof MOCK_PROJECT_PROGRESS;
  equipmentUsage: typeof MOCK_EQUIPMENT_STATUS_COUNTS;
  contributionLeaderboard: typeof MOCK_CONTRIBUTION_LEADERBOARD;
  anomalies: {
    overdueCount: number;
    pendingDispatchCount: number;
    pendingReviewCount: number;
    overdueTasks: MockAnomalyTaskRef[];
    pendingDispatchTasks: MockAnomalyTaskRef[];
    pendingReviewTasks: MockAnomalyTaskRef[];
  };
}

export function getDashboardOverview(caller: DashboardCaller, range: DashboardRange = "week"): DashboardOverview {
  if (!isDHPlus(caller.roleCodes)) {
    throw new MockDashboardError(403, "FORBIDDEN_ROLE", "这个页面只有部长以上能看");
  }
  return {
    range,
    taskOverview: MOCK_TASK_STATUS_COUNTS,
    memberWorkload: MOCK_MEMBER_WORKLOAD,
    projectProgress: MOCK_PROJECT_PROGRESS,
    equipmentUsage: MOCK_EQUIPMENT_STATUS_COUNTS,
    contributionLeaderboard: MOCK_CONTRIBUTION_LEADERBOARD,
    anomalies: {
      overdueCount: MOCK_OVERDUE_TASKS.length,
      pendingDispatchCount: MOCK_PENDING_DISPATCH_TASKS.length,
      pendingReviewCount: MOCK_PENDING_REVIEW_TASKS.length,
      overdueTasks: MOCK_OVERDUE_TASKS,
      pendingDispatchTasks: MOCK_PENDING_DISPATCH_TASKS,
      pendingReviewTasks: MOCK_PENDING_REVIEW_TASKS,
    },
  };
}

// ---------------------------------------------------------------------
// GET /dashboard/project/:id（《接口》§3.8 行2，`DH+`|`+PL`(本组)）
// ---------------------------------------------------------------------

export function getProjectDashboard(caller: DashboardCaller, projectId: string) {
  const project = MOCK_PROJECT_PROGRESS.find((p) => p.projectId === projectId);
  if (!project) {
    throw new MockDashboardError(404, "NOT_FOUND", "没找到这个项目，可能已经被删掉了");
  }
  // mock 简化：`+PL` 叠加角色暂未纳入本骨架计算（同 `mock-role.ts` 现状——
  // 仅 IC/DH/ST/+SA 四码，`+PL` 无消费方前未计算，见 `mock-role.ts` 头部注释），
  // 本端点权限判定收窄为 `DH+`，与 mock 会话体系当前能力一致，不假装支持
  // 尚未落地的 `+PL` 判定（避免"看似支持实则永远走不到"的伪造分支）。
  if (!isDHPlus(caller.roleCodes)) {
    throw new MockDashboardError(403, "FORBIDDEN_VISIBILITY", "只能查看自己带的项目组");
  }
  return {
    projectId: project.projectId,
    projectName: project.name,
    projectStatus: project.status,
    completedRatio: project.completedRatio,
    memberWorkload: MOCK_MEMBER_WORKLOAD,
  };
}

// ---------------------------------------------------------------------
// GET /dashboard/me（《接口》§3.8 行3，`SELF`）
// ---------------------------------------------------------------------

export function getMyDashboard(caller: DashboardCaller) {
  return (
    MOCK_MY_DASHBOARD_BY_MEMBER[caller.memberId] ?? {
      tasks: [],
      contribution: { total: 0, entries: 0 },
      equipment: [],
      schedule: [],
    }
  );
}

// ---------------------------------------------------------------------
// GET /dashboard/export（《接口》§3.8 行4，`DH+`）—— 学期范围排队，不同步导出
// ---------------------------------------------------------------------

export function requestDashboardExport(
  caller: DashboardCaller,
  format: "csv" | "xlsx",
  range: DashboardRange = "week",
): { format: string; range: DashboardRange; queued: boolean; downloadUrl: string | null } {
  if (!isDHPlus(caller.roleCodes)) {
    throw new MockDashboardError(403, "FORBIDDEN_ROLE", "这个页面只有部长以上能看");
  }
  if (range === "semester") {
    throw new MockDashboardError(429, "RATE_LIMITED", "操作有点频繁，请求已排队，稍后自动完成");
  }
  return { format, range, queued: false, downloadUrl: null };
}
