// Mock 版 `task/`+`approval/` 业务逻辑 —— 契约对齐 `apps/api/src/modules/task/task.service.ts`
// 与 `apps/api/src/modules/task/task-state-machine.ts`（《接口》§3.2、《数据模型》§4/§13）。
// 仅供 Next route handler（`src/app/api/tasks/**/route.ts`、`src/app/api/approvals/**/route.ts`）
// 调用，不得被页面组件直接引用（同 `mock-auth-service.ts` 既有约定）。
//
// 忠实性红线（任务卡 T14 硬约束）：本文件不得为"走通流程"而放行后端真实会拒绝的
// 操作——`updateTask()` 对非 `pending_dispatch` 状态的拦截逻辑逐字对齐
// `task.service.ts` `updateTask()` 第 316-318 行（`STATE_TRANSITION_ILLEGAL`
// "任务已经派出去了，改动请先联系接手人"），任何前端改动都不得绕开这条真实存在
// 的后端拒绝行为。
import { randomUUID } from "node:crypto";
import {
  MOCK_APPROVAL_RECORDS,
  MOCK_BATCH_TOKENS,
  MOCK_MEMBERS,
  MOCK_TASKS,
  MOCK_TASK_ASSIGNMENTS,
  MOCK_TASK_TYPES,
  type MockApprovalRecord,
  type MockTask,
  type MockTaskAssignment,
} from "./mock-task-data";
import type { TaskPriority, TaskStatus } from "./mock-task-types";

export class MockTaskError extends Error {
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

// ---------------------------------------------------------------------
// GET /tasks（《接口》§3.2 行2）
// ---------------------------------------------------------------------

export interface ListTasksQuery {
  status?: TaskStatus;
  priority?: TaskPriority;
  page?: number;
  pageSize?: number;
}

export function listTasks(query: ListTasksQuery): { data: MockTask[]; meta: { page: number; pageSize: number; total: number } } {
  let filtered = MOCK_TASKS.slice();
  if (query.status) {
    filtered = filtered.filter((t) => t.status === query.status);
  }
  if (query.priority) {
    filtered = filtered.filter((t) => t.priority === query.priority);
  }
  const page = query.page && query.page > 0 ? query.page : 1;
  const pageSize = query.pageSize && query.pageSize > 0 ? Math.min(query.pageSize, 100) : 20;
  const start = (page - 1) * pageSize;
  const pageRows = filtered.slice(start, start + pageSize);
  return { data: pageRows, meta: { page, pageSize, total: filtered.length } };
}

// ---------------------------------------------------------------------
// GET /tasks/:id（《接口》§3.2 行3）
// ---------------------------------------------------------------------

export function getTaskById(id: string): MockTask {
  const task = MOCK_TASKS.find((t) => t.id === id);
  if (!task) {
    throw new MockTaskError(404, "NOT_FOUND", "没找到这条记录，可能已经被删掉了");
  }
  return task;
}

export function getAssignmentsByTaskId(taskId: string): MockTaskAssignment[] {
  return MOCK_TASK_ASSIGNMENTS.filter((a) => a.taskId === taskId);
}

export function getApprovalsBySubject(subjectId: string): MockApprovalRecord[] {
  return MOCK_APPROVAL_RECORDS.filter((r) => r.subjectId === subjectId);
}

export function getTaskTypeById(id: string) {
  return MOCK_TASK_TYPES.find((t) => t.id === id) ?? null;
}

export function getMemberById(id: string) {
  return MOCK_MEMBERS.find((m) => m.id === id) ?? null;
}

// ---------------------------------------------------------------------
// PATCH /tasks/:id（《接口》§3.2 行4，仅 `pending_dispatch` 可编辑）
//
// 逐字对齐真实后端 `task.service.ts` `updateTask()`：非 `pending_dispatch`
// 状态一律 409 `STATE_TRANSITION_ILLEGAL`，不因调用方是部长/创建人而放行——
// 这是任务卡 T14 STOP 点明确要求"前端不得用 disabled 按钮掩盖后端未拦截的
// 事实"的对偶面：后端本就会真实拒绝，mock 层必须原样重现这个拒绝，不能因为
// mock 环境"图省事"而放行编辑。
// ---------------------------------------------------------------------

export interface UpdateTaskInput {
  title?: string;
  deliverableDeadline?: string;
  deliverableType?: string;
  priority?: TaskPriority;
}

export function updateTask(id: string, dto: UpdateTaskInput): MockTask {
  const task = getTaskById(id);
  if (task.status !== "pending_dispatch") {
    throw new MockTaskError(409, "STATE_TRANSITION_ILLEGAL", "任务已经派出去了，改动请先联系接手人");
  }
  Object.assign(task, dto, { updatedAt: new Date().toISOString() });
  return task;
}

// ---------------------------------------------------------------------
// POST /tasks/:id/dispatch（《接口》§3.2 行5，《数据模型》§4.3 三种方式）
// ---------------------------------------------------------------------

export interface DispatchTaskInput {
  method: "direct_assign" | "square_claim" | "assign_confirm";
  inviteeMemberId?: string;
  requiredHeadcount?: number;
  role?: "photography" | "videography" | "both";
}

export function dispatchTask(taskId: string, dto: DispatchTaskInput, callerId: string): { task: MockTask; assignment: MockTaskAssignment } {
  const task = getTaskById(taskId);

  if (task.status !== "pending_dispatch") {
    throw new MockTaskError(409, "STATE_TRANSITION_ILLEGAL", "这个任务现在不在待派发状态，刷新看看最新情况再操作");
  }
  if (task.requiresApprovalToPublish) {
    throw new MockTaskError(422, "BUSINESS_RULE_REJECTED", "这个任务还没经过部长审批");
  }
  if (dto.method === "direct_assign" && !dto.inviteeMemberId) {
    throw new MockTaskError(400, "VALIDATION_FAILED", "直接指派需要指定被指派人");
  }
  if (dto.method === "assign_confirm" && !dto.inviteeMemberId) {
    throw new MockTaskError(400, "VALIDATION_FAILED", "指派+确认需要指定受邀人");
  }

  const assignment: MockTaskAssignment = {
    id: `assign-${randomUUID()}`,
    taskId: task.id,
    method: dto.method,
    assignedByMemberId: dto.method !== "square_claim" ? callerId : undefined,
    inviteeMemberId: dto.method === "assign_confirm" || dto.method === "direct_assign" ? dto.inviteeMemberId : undefined,
    role: dto.role ?? "both",
    confirmStatus: dto.method === "assign_confirm" ? "awaiting_confirmation" : "confirmed",
    confirmDeadline:
      dto.method === "assign_confirm" ? new Date(Date.now() + 48 * 3600 * 1000).toISOString() : undefined,
  };
  MOCK_TASK_ASSIGNMENTS.push(assignment);

  task.status = "dispatched_pending_accept";
  task.updatedAt = new Date().toISOString();
  if (dto.requiredHeadcount) {
    task.requiredHeadcount = dto.requiredHeadcount;
  }

  return { task, assignment };
}

// ---------------------------------------------------------------------
// POST /tasks/:id/review（《接口》§3.2 行10）—— 部长/指导老师终审，
// 创意视频须双审齐全才能 completed（PRD §4.2.10）。
// ---------------------------------------------------------------------

export interface ReviewTaskInput {
  decision: "approved" | "rejected" | "rework_required";
  comment?: string;
}

export function reviewTask(
  taskId: string,
  dto: ReviewTaskInput,
  caller: { memberId: string; baseRole: "instructor" | "chair" | "department_head" | "staff" },
): { task: MockTask; approval: MockApprovalRecord } {
  const task = getTaskById(taskId);

  if (dto.decision === "rejected") {
    throw new MockTaskError(400, "VALIDATION_FAILED", "交付审核只能选择通过或返工，驳回仅用于任务立项审批");
  }
  if (task.status !== "pending_review") {
    throw new MockTaskError(409, "STATE_TRANSITION_ILLEGAL", "这个任务现在不在待审核状态，刷新看看最新情况再操作");
  }

  const taskType = getTaskTypeById(task.taskTypeId);
  const isDualReview = taskType?.deliveryReviewMode === "department_head_and_instructor_dual";

  if (dto.decision === "rework_required") {
    if (!dto.comment) {
      throw new MockTaskError(400, "VALIDATION_FAILED", "返工需要填写理由，让接手人知道具体改哪里");
    }
    const approval: MockApprovalRecord = {
      id: `approval-${randomUUID()}`,
      subjectType: isDualReview ? "creative_video_dual_review" : "task_delivery_review",
      subjectId: task.id,
      reviewRound: caller.baseRole === "department_head" ? "final_by_department_head" : "final_by_instructor_or_chair_deputy",
      approverMemberId: caller.memberId,
      isChairDeputyForInstructor: isDualReview && caller.baseRole === "chair",
      decision: "rework_required",
      comment: dto.comment,
      decidedAt: new Date().toISOString(),
    };
    MOCK_APPROVAL_RECORDS.push(approval);
    task.status = "reworking";
    task.progressStage = "fine_cut";
    task.reworkCount += 1;
    task.updatedAt = new Date().toISOString();
    return { task, approval };
  }

  // decision === 'approved'
  const reviewRound = isDualReview
    ? caller.baseRole === "department_head"
      ? ("final_by_department_head" as const)
      : ("final_by_instructor_or_chair_deputy" as const)
    : ("final_by_department_head" as const);

  const approval: MockApprovalRecord = {
    id: `approval-${randomUUID()}`,
    subjectType: isDualReview ? "creative_video_dual_review" : "task_delivery_review",
    subjectId: task.id,
    reviewRound,
    approverMemberId: caller.memberId,
    isChairDeputyForInstructor: isDualReview && caller.baseRole === "chair",
    decision: "approved",
    comment: dto.comment ?? null,
    decidedAt: new Date().toISOString(),
  };
  MOCK_APPROVAL_RECORDS.push(approval);

  if (!isDualReview) {
    task.status = "completed";
    task.updatedAt = new Date().toISOString();
    return { task, approval };
  }

  // 创意视频双审：两个不同审核轮都通过才 completed（PRD §4.2.10"须部长+指导老师
  // 都通过才算完成"，`task.service.ts` reviewTask() 同一判据）。
  const existing = getApprovalsBySubject(task.id).filter((r) => r.decision === "approved");
  const deptApproved = existing.some((r) => r.reviewRound === "final_by_department_head");
  const instructorApproved = existing.some((r) => r.reviewRound === "final_by_instructor_or_chair_deputy");
  if (deptApproved && instructorApproved) {
    task.status = "completed";
    task.updatedAt = new Date().toISOString();
  }
  return { task, approval };
}

// ---------------------------------------------------------------------
// GET /approvals（《接口》审批只读查询）—— 供审批看板列出待审批队列。
// mock 层扩展一个"跨任务查待审批队列"的聚合视图（真实后端只读端点是
// 按单一 subjectId 查询，看板场景由前端对 `GET /tasks?status=pending_review`
// 结果逐条判断当前用户是否为待决审核人，与 `task.service.ts` reviewTask()
// 的权限判定逻辑保持一致，不发明后端未提供的聚合端点）。
// ---------------------------------------------------------------------

export interface PendingApprovalItem {
  task: MockTask;
  isDualReview: boolean;
  deptApproved: boolean;
  instructorApproved: boolean;
}

export function listPendingApprovals(): PendingApprovalItem[] {
  return MOCK_TASKS.filter((t) => t.status === "pending_review").map((task) => {
    const taskType = getTaskTypeById(task.taskTypeId);
    const isDualReview = taskType?.deliveryReviewMode === "department_head_and_instructor_dual";
    const approved = getApprovalsBySubject(task.id).filter((r) => r.decision === "approved");
    return {
      task,
      isDualReview,
      deptApproved: approved.some((r) => r.reviewRound === "final_by_department_head"),
      instructorApproved: approved.some((r) => r.reviewRound === "final_by_instructor_or_chair_deputy"),
    };
  });
}

// ---------------------------------------------------------------------
// 深链批量派发 token 校验（《架构》§4.3，任务卡 T14 硬约束）——
// 一次性 token：`status='active'` 才可用，`used`/`expired` 一律拒绝并
// 返回统一文案"链接已失效"（任务卡 line 728/733 明确要求的边界场景②口径，
// 同 T34 通知文案口径对齐要求，见任务卡 line 1543）。
// ---------------------------------------------------------------------

export interface BatchTokenValidation {
  valid: boolean;
  action?: "dispatch";
  taskIds?: string[];
  tasks?: MockTask[];
}

export function validateBatchToken(token: string): BatchTokenValidation {
  const record = MOCK_BATCH_TOKENS.find((t) => t.token === token);
  if (!record || record.status !== "active") {
    return { valid: false };
  }
  const tasks = record.taskIds.map((id) => MOCK_TASKS.find((t) => t.id === id)).filter((t): t is MockTask => Boolean(t));
  return { valid: true, action: record.action, taskIds: record.taskIds, tasks };
}

/** 批量派发提交后将 token 标记为已用（一次性语义，防止链接外泄复用）。 */
export function consumeBatchToken(token: string): void {
  const record = MOCK_BATCH_TOKENS.find((t) => t.token === token);
  if (record) {
    record.status = "used";
  }
}

export function batchDispatch(
  taskIds: string[],
  dto: DispatchTaskInput,
  callerId: string,
): { dispatched: string[]; failed: { taskId: string; message: string }[] } {
  const dispatched: string[] = [];
  const failed: { taskId: string; message: string }[] = [];
  for (const taskId of taskIds) {
    try {
      dispatchTask(taskId, dto, callerId);
      dispatched.push(taskId);
    } catch (err) {
      const message = err instanceof MockTaskError ? err.message : "派发失败";
      failed.push({ taskId, message });
    }
  }
  return { dispatched, failed };
}
