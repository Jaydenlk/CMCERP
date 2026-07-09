// Mock 版 `project/` 业务逻辑 —— 契约对齐《接口》§3.4、《数据模型》§6。
// 仅供 Next route handler（`src/app/api/projects/**/route.ts`）调用，不得被页面
// 组件直接引用（同 `mock-task-service.ts`/`mock-equipment-service.ts` 既有约定）。
//
// 项目看板聚合口径（任务卡 T21 交付物"项目看板：任务集/设备预留/进度总览"）：
// `PROJECT_TASK_LINK`/`PROJECT_EQUIPMENT_LINK` 是本卡新增的关联映射（T14 落地的
// `MOCK_TASKS` 全部 `projectId=null`，尚未与项目域打通），本服务通过映射表聚合，
// 不篡改 T14 既有任务数据的 `projectId` 字段（避免跨任务卡数据契约冲突）。
import { MOCK_TASKS, type MockTask } from "./mock-task-data";
import { MOCK_EQUIPMENT, type MockEquipment } from "./mock-equipment-data";
import {
  MOCK_PROJECTS,
  MOCK_PROJECT_MEMBERS,
  PROJECT_EQUIPMENT_LINK,
  PROJECT_TASK_LINK,
  type MockProject,
} from "./mock-project-data";

export class MockProjectError extends Error {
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

export interface ListProjectsQuery {
  department?: MockProject["department"];
  status?: MockProject["status"];
}

export function listProjects(query: ListProjectsQuery): MockProject[] {
  let filtered = MOCK_PROJECTS.slice();
  if (query.department) {
    filtered = filtered.filter((p) => p.department === query.department);
  }
  if (query.status) {
    filtered = filtered.filter((p) => p.status === query.status);
  }
  return filtered;
}

export function getProjectById(id: string): MockProject {
  const project = MOCK_PROJECTS.find((p) => p.id === id);
  if (!project) {
    throw new MockProjectError(404, "NOT_FOUND", "没找到这个项目，可能已经被删掉了");
  }
  return project;
}

/** 项目当前有效成员（`leftAt` 为空，《数据模型》§6.2 判据）。 */
export function getActiveMembers(projectId: string): string[] {
  return MOCK_PROJECT_MEMBERS.filter((m) => m.projectId === projectId && !m.leftAt).map((m) => m.memberId);
}

/** 任务集：项目关联的全部任务（供看板"任务集"卡片）。 */
export function getProjectTasks(projectId: string): MockTask[] {
  const taskIds = PROJECT_TASK_LINK[projectId] ?? [];
  return taskIds
    .map((id) => MOCK_TASKS.find((t) => t.id === id))
    .filter((t): t is MockTask => Boolean(t));
}

/** 设备预留：项目关联的设备（供看板"设备预留"卡片）。 */
export function getProjectEquipment(projectId: string): MockEquipment[] {
  const equipmentIds = PROJECT_EQUIPMENT_LINK[projectId] ?? [];
  return equipmentIds
    .map((id) => MOCK_EQUIPMENT.find((e) => e.id === id))
    .filter((e): e is MockEquipment => Boolean(e));
}

const TERMINAL_TASK_STATUSES: MockTask["status"][] = ["completed", "archived", "cancelled"];

export interface ProjectProgressSummary {
  totalTasks: number;
  completedTasks: number;
  inProgressTasks: number;
  pendingTasks: number;
  completionRate: number;
}

/** 进度总览：任务集完成度统计（供看板进度条）。 */
export function getProjectProgress(projectId: string): ProjectProgressSummary {
  const tasks = getProjectTasks(projectId);
  const totalTasks = tasks.length;
  const completedTasks = tasks.filter((t) => t.status === "completed").length;
  const pendingTasks = tasks.filter((t) => t.status === "pending_dispatch").length;
  const inProgressTasks = totalTasks - completedTasks - pendingTasks;
  return {
    totalTasks,
    completedTasks,
    inProgressTasks,
    pendingTasks,
    completionRate: totalTasks === 0 ? 0 : Math.round((completedTasks / totalTasks) * 100),
  };
}

export interface ProjectBoardItem {
  project: MockProject;
  memberCount: number;
  tasks: MockTask[];
  equipment: MockEquipment[];
  progress: ProjectProgressSummary;
}

/** 项目看板聚合视图（一次性拼出任务集/设备预留/进度总览三类信息，供看板页调用）。 */
export function listProjectBoard(query: ListProjectsQuery): ProjectBoardItem[] {
  return listProjects(query).map((project) => ({
    project,
    memberCount: getActiveMembers(project.id).length,
    tasks: getProjectTasks(project.id),
    equipment: getProjectEquipment(project.id),
    progress: getProjectProgress(project.id),
  }));
}

// ---------------------------------------------------------------------
// POST /projects/:id/close（《接口》§3.4 行6）—— 结项前必须校验项目下全部任务
// 属于终态集合，否则拒绝（对齐《数据模型》§6.1.1 判据）。
// ---------------------------------------------------------------------

export function closeProject(projectId: string): MockProject {
  const project = getProjectById(projectId);
  const tasks = getProjectTasks(projectId);
  const hasNonTerminal = tasks.some((t) => !TERMINAL_TASK_STATUSES.includes(t.status));
  if (hasNonTerminal) {
    throw new MockProjectError(422, "BUSINESS_RULE_REJECTED", "这个项目还有任务没完成，处理完再结项");
  }
  project.status = "closed";
  return project;
}
