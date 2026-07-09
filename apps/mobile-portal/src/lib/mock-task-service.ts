// Mock 版 `task/` 业务逻辑 —— 契约对齐《接口设计》§3.2 与 `apps/api` 的
// `task/task.service.ts`（T12 已落地真实状态机，本文件的分支/错误码/文案与其保持一致，
// 不得为了"走通"伪造后端不具备的行为，见任务卡 T15 mock BFF 纪律）。
// 仅供 `src/app/api/tasks/**/route.ts` 调用，不得被页面组件直接引用（同 T09/T10 分层约定）。
import {
  MOCK_MEMBER_IDS,
  PROGRESS_STAGE_ORDER,
  getMockTaskStore,
  normalizeMemberId,
  type MockProgressStage,
  type MockTask,
} from "./mock-task-data";

export interface AppErrorBody {
  error: { code: string; message: string };
}

export class MockTaskError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }

  toBody(): AppErrorBody {
    return { error: { code: this.code, message: this.message } };
  }
}

function requireMemberId(memberId: string | null): string {
  const normalized = normalizeMemberId(memberId);
  if (!normalized) {
    throw new MockTaskError(401, "UNAUTHENTICATED", "登录状态过期了，重新登录一下");
  }
  return normalized;
}

function findTaskOr404(taskId: string): MockTask {
  const task = getMockTaskStore().find((t) => t.id === taskId);
  if (!task) {
    throw new MockTaskError(404, "NOT_FOUND", "没找到这条任务，可能已经被删掉了");
  }
  return task;
}

/**
 * `GET /tasks` — 《接口》§3.2 行 2：干事查询只返回与自己相关的任务
 * （`inviteeMemberId`/`claimedByMemberId`/`createdByMemberId`/当前持有人 = self）。
 */
export function listTasksForMember(memberId: string | null): MockTask[] {
  const self = requireMemberId(memberId);
  return getMockTaskStore().filter(
    (task) =>
      task.assignment.inviteeMemberId === self ||
      task.currentHolderMemberId === self ||
      task.createdByMemberId === self,
  );
}

/** `GET /tasks/:id` — 同上可见性规则，非相关方 403 `FORBIDDEN_VISIBILITY`。 */
export function getTaskForMember(memberId: string | null, taskId: string): MockTask {
  const self = requireMemberId(memberId);
  const task = findTaskOr404(taskId);
  const isRelated =
    task.assignment.inviteeMemberId === self ||
    task.currentHolderMemberId === self ||
    task.createdByMemberId === self;
  if (!isRelated) {
    throw new MockTaskError(403, "FORBIDDEN_VISIBILITY", "这条不是你能看的内容");
  }
  return task;
}

export type RespondDecision = "accept" | "decline";

/**
 * `POST /tasks/assignments/:id/respond` — 《接口》§3.2 行 7。
 * 权限 `SELF`（受邀人本人）；拒绝必须携带理由（PRD §4.2.5"合理拒绝需说明理由"，
 * 前端已拦截空提交，这里服务层同样兜底校验，防止绕过前端直接调接口）。
 */
export function respondToAssignment(
  memberId: string | null,
  assignmentId: string,
  decision: RespondDecision,
  declineReason?: string,
): MockTask {
  const self = requireMemberId(memberId);
  const task = getMockTaskStore().find((t) => t.assignment.id === assignmentId);
  if (!task) {
    throw new MockTaskError(404, "NOT_FOUND", "没找到这条邀请，可能已经被删掉了");
  }
  if (task.assignment.inviteeMemberId !== self) {
    throw new MockTaskError(403, "FORBIDDEN_ROLE", "这条邀请不是发给你的");
  }
  if (task.assignment.confirmStatus !== "awaiting_confirmation") {
    throw new MockTaskError(
      409,
      "STATE_TRANSITION_ILLEGAL",
      "这个邀请已经处理过了，刷新看看最新情况",
    );
  }

  if (decision === "decline") {
    const reason = (declineReason ?? "").trim();
    if (reason.length === 0) {
      throw new MockTaskError(400, "VALIDATION_FAILED", "拒绝前写一下理由，方便部长安排别人");
    }
    task.assignment.confirmStatus = "declined";
    task.assignment.declineReason = reason;
    task.status = "rejected";
    task.currentHolderMemberId = null;
    return task;
  }

  task.assignment.confirmStatus = "confirmed";
  task.status = "accepted_in_progress";
  task.currentHolderMemberId = self;
  return task;
}

/**
 * `PATCH /tasks/:id/progress` — 《接口》§3.2 行 10。
 * 权限 `SELF`（当前持有人）；非当前持有人（未接手/已交接走）→ `FORBIDDEN_ROLE`，
 * 文案与《接口》表格逐字对齐"这个任务现在不是你在跟进"（T15 边界②）。
 * 跳阶段允许（进度条阶段独立于状态机，PRD §4.2.7），但记录跳跃标记供复核。
 */
export function updateTaskProgress(
  memberId: string | null,
  taskId: string,
  progressStage: MockProgressStage,
): { task: MockTask; skipped: boolean } {
  const self = requireMemberId(memberId);
  const task = findTaskOr404(taskId);

  if (task.currentHolderMemberId !== self) {
    throw new MockTaskError(403, "FORBIDDEN_ROLE", "这个任务现在不是你在跟进");
  }
  if (task.status !== "accepted_in_progress" && task.status !== "pending_review") {
    throw new MockTaskError(
      409,
      "STATE_TRANSITION_ILLEGAL",
      "这个任务状态变了，刷新看看最新情况再操作",
    );
  }

  const fromIndex = PROGRESS_STAGE_ORDER.indexOf(task.progressStage);
  const toIndex = PROGRESS_STAGE_ORDER.indexOf(progressStage);
  const skipped = toIndex > fromIndex + 1;

  task.progressStage = progressStage;
  task.progressLog.push({ stage: progressStage, at: new Date().toISOString() });
  return { task, skipped };
}

/** 供页面/路由层展示"演示身份切换"用——非契约要求，仅 mock 层辅助导出。 */
export const MOCK_DEFAULT_MEMBER_ID = MOCK_MEMBER_IDS.STAFF_A;
export { MOCK_MEMBER_IDS };
