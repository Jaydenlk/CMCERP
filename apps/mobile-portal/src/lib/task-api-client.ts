// 客户端任务 API 封装 —— 页面组件通过本文件调用真实任务接口，
// 不直接 fetch 裸路径（同 T10 分层约定：页面依赖"看得见的函数签名"，不依赖内部实现）。
// 响应/错误包络对齐《接口设计》§1.3。
//
// 【fanout/task 接线】docs/11 §5 mobile-portal 推荐策略：删 route.ts，页面/本
// 抽象层改直调真实 apps/api（`real-task-api-client.ts`）。`fetchMyTasks()` 试点
// 阶段已完成（WIRE-a）；本轮把 `fetchTaskDetail`/`respondToAssignment`/
// `updateTaskProgress` 三个函数也切到真实调用，`src/app/api/tasks/[id]/route.ts`、
// `.../progress/route.ts`、`.../assignments/[id]/respond/route.ts` 三个 mock
// route.ts 随之删除（不再有任何调用方，见同批提交）。
import {
  fetchRealTaskDetail,
  fetchRealTasks,
  respondToAssignmentReal,
  updateTaskProgressReal,
  RealTaskApiError,
} from "./real-task-api-client";
import type { MockProgressStage, MockTask } from "./mock-task-data";

export class TaskApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "TaskApiError";
  }
}

function rethrowAsTaskApiError(err: unknown): never {
  if (err instanceof RealTaskApiError) {
    throw new TaskApiError(err.code, err.message);
  }
  throw err;
}

export async function fetchMyTasks(): Promise<MockTask[]> {
  try {
    return await fetchRealTasks();
  } catch (err) {
    rethrowAsTaskApiError(err);
  }
}

export async function fetchTaskDetail(taskId: string): Promise<MockTask> {
  try {
    return await fetchRealTaskDetail(taskId);
  } catch (err) {
    rethrowAsTaskApiError(err);
  }
}

export async function respondToAssignment(
  assignmentId: string,
  decision: "accept" | "decline",
  declineReason?: string,
): Promise<MockTask> {
  try {
    return await respondToAssignmentReal(assignmentId, decision, declineReason);
  } catch (err) {
    rethrowAsTaskApiError(err);
  }
}

/**
 * 【fanout/task 接线】新增 `currentStage` 入参（调用点改动，见
 * `(main)/tasks/[id]/page.tsx` `ProgressSection.commitStage()`）：真实
 * `PATCH /tasks/:id/progress` 响应不带 `skippedStage` 标记（见
 * `real-task-api-client.ts` `updateTaskProgressReal()` 注释），需要提交前
 * 已知的当前阶段才能在客户端复算"是否非相邻推进"，语义与后端判据一致。
 */
export async function updateTaskProgress(
  taskId: string,
  progressStage: MockProgressStage,
  currentStage: MockProgressStage,
): Promise<{ task: MockTask; skippedStage: boolean }> {
  try {
    return await updateTaskProgressReal(taskId, currentStage, progressStage);
  } catch (err) {
    rethrowAsTaskApiError(err);
  }
}
