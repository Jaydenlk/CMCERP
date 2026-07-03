// `Project.status` 状态机守卫 — 《数据模型》§6.1.1（trap-1：本实体 `status`
// 独立状态机，禁止复用其余实体的通用 `setStatus()`）。
//
// 分工（与 `../task/task-state-machine.ts`/`task.service.ts` 同一原则）：
// 本文件只负责"这是不是一条结构上已定义的合法弧"这一纯函数判断，不做任何
// 数据库查询；"结项前必须校验项目下全部 Task.status 属于终态集合" 这条
// 判据需要联表 `Task`，职责归 `project.service.ts`（`closeProject()`），
// 不下沉到本文件（保持本文件零依赖、可独立单测）。
//
// 状态图（原文抄自《数据模型》§6.1.1）：
//   active（进行中） --结项复盘完成--> closed（已结项）
//   closed --超过留存期归档--> archived（终态）
import { ProjectStatus } from "./entities/project.entity";

const LEGAL_TRANSITIONS: Record<ProjectStatus, readonly ProjectStatus[]> = {
  active: ["closed"],
  closed: ["archived"],
  archived: [],
};

export class IllegalProjectStatusTransitionError extends Error {
  constructor(from: ProjectStatus, to: ProjectStatus) {
    super(`非法的 Project.status 迁移: ${from} -> ${to}`);
    this.name = "IllegalProjectStatusTransitionError";
  }
}

/** 唯一的结构合法性校验入口——业务规则（结项前置任务终态校验）另在服务层实现，见文件头注释。 */
export function assertProjectStatusTransition(
  from: ProjectStatus,
  to: ProjectStatus,
): void {
  if (!LEGAL_TRANSITIONS[from].includes(to)) {
    throw new IllegalProjectStatusTransitionError(from, to);
  }
}
