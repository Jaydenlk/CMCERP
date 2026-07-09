// Mock 固定数据 — 对应《数据模型》§6 `Project`/`ProjectMember`。
// 字段集合对齐《数据模型》§6.1-6.2，仅供开发态/Playwright 验收使用（沿用
// `mock-task-data.ts`/`mock-equipment-data.ts` 同样的设计思路，T21 不重新发明）。
export type ProjectStatus = "active" | "closed" | "archived";
export type ProjectDepartment = "photo" | "video" | "joint";

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  active: "进行中",
  closed: "已结项",
  archived: "已归档",
};

export const PROJECT_DEPARTMENT_LABEL: Record<ProjectDepartment, string> = {
  photo: "摄影部",
  video: "摄像部",
  joint: "联合项目",
};

export interface MockProject {
  id: string;
  name: string;
  goal?: string;
  department: ProjectDepartment;
  startAt: string;
  endAt: string;
  status: ProjectStatus;
  wrapupReportKnowledgeItemId?: string;
}

/**
 * - proj-001：`active`，关联 task-001/task-002/task-004（T14 既有 mock 任务），
 *   演示"任务集 + 设备预留 + 进度总览"三类信息在同一张看板卡片上的聚合展示。
 * - proj-002：`active`，无关联任务（补充"任务集为空"的空态展示，避免看板只有
 *   一条数据显得像巧合）。
 */
export const MOCK_PROJECTS: MockProject[] = [
  {
    id: "proj-001",
    name: "迎新季专项",
    goal: "覆盖迎新晚会、开学典礼全流程影像记录",
    department: "joint",
    startAt: "2026-07-01",
    endAt: "2026-08-15",
    status: "active",
  },
  {
    id: "proj-002",
    name: "毕业季纪录片",
    goal: "跟拍毕业季系列活动，产出纪录片成片",
    department: "video",
    startAt: "2026-07-05",
    endAt: "2026-09-30",
    status: "active",
  },
];

export interface MockProjectMember {
  projectId: string;
  memberId: string;
  joinedAt: string;
  leftAt?: string;
}

export const MOCK_PROJECT_MEMBERS: MockProjectMember[] = [
  { projectId: "proj-001", memberId: "mock-member-feishu-001", joinedAt: "2026-07-01T09:00:00.000Z" },
  { projectId: "proj-001", memberId: "mock-member-staff-001", joinedAt: "2026-07-01T09:00:00.000Z" },
  { projectId: "proj-002", memberId: "mock-member-staff-002", joinedAt: "2026-07-05T09:00:00.000Z" },
];

/** 项目→任务关联（复用 T14 `MOCK_TASKS` 的 `projectId` 字段，本卡不重复建任务数据）。 */
export const PROJECT_TASK_LINK: Record<string, string[]> = {
  "proj-001": ["task-001", "task-002", "task-004"],
  "proj-002": [],
};

/** 项目→设备预留关联（复用本卡 `MOCK_EQUIPMENT` 的 `id`，演示设备预留总览）。 */
export const PROJECT_EQUIPMENT_LINK: Record<string, string[]> = {
  "proj-001": ["eq-001", "eq-002"],
  "proj-002": [],
};
