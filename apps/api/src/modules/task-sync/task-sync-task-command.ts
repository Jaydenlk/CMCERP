import { createHash } from "node:crypto";
import type { ApprovalReviewRound } from "../approval/entities/approval-record.entity";
import type {
  TaskPriority,
  TaskStatus,
} from "../task/entities/task.entity";
import type {
  TaskAssignmentMethod,
  TaskAssignmentRole,
} from "../task/entities/task-assignment.entity";

interface TaskSyncCommandBase {
  readonly taskId: string;
}

interface ConfirmedTaskSyncCommand {
  readonly confirmationActionLogId: string;
}

export type TaskSyncTaskCommand =
  | (TaskSyncCommandBase & {
      readonly type: "update_fields";
      readonly patch: Readonly<{
        deliverableDeadline?: string;
        priority?: TaskPriority;
      }>;
    })
  | (TaskSyncCommandBase &
      ConfirmedTaskSyncCommand & {
        readonly type: "dispatch";
        readonly method: TaskAssignmentMethod;
        readonly inviteeMemberId?: string;
        readonly requiredHeadcount?: number;
        readonly role?: TaskAssignmentRole;
      })
  | (TaskSyncCommandBase & {
      readonly type: "respond_assignment";
      readonly assignmentId: string;
      readonly decision: "accept";
    })
  | (TaskSyncCommandBase &
      ConfirmedTaskSyncCommand & {
        readonly type: "respond_assignment";
        readonly assignmentId: string;
        readonly decision: "decline";
        readonly declineReason: string;
      })
  | (TaskSyncCommandBase &
      ConfirmedTaskSyncCommand & {
        readonly type: "submit_for_review";
        readonly deliverableUrl: string;
      })
  | (TaskSyncCommandBase &
      ConfirmedTaskSyncCommand & {
      readonly type: "review";
      readonly decision: "approved" | "rework_required";
      readonly reviewRound: ApprovalReviewRound;
      readonly comment?: string;
        readonly extendDeadline?: boolean;
      })
  | (TaskSyncCommandBase &
      ConfirmedTaskSyncCommand & {
        readonly type: "reassign";
        readonly newAssigneeMemberId: string;
        readonly reason: string;
      })
  | (TaskSyncCommandBase &
      ConfirmedTaskSyncCommand & {
        readonly type: "cancel";
        readonly reason: string;
      });

export type TaskSyncTaskCommandRejectionCode =
  | "unsupported_target"
  | "illegal_source_status"
  | "missing_context"
  | "ambiguous_rejection"
  | "confirmation_required";

export type TaskSyncTaskCommandDecision =
  | { readonly kind: "noop" }
  | { readonly kind: "command"; readonly command: TaskSyncTaskCommand }
  | {
      readonly kind: "rejected";
      readonly code: TaskSyncTaskCommandRejectionCode;
      readonly reason: string;
    };

export interface TaskSyncStatusIntentContext {
  readonly dispatch?: Readonly<{
    method: TaskAssignmentMethod;
    inviteeMemberId?: string;
    requiredHeadcount?: number;
    role?: TaskAssignmentRole;
  }>;
  readonly assignmentId?: string;
  readonly deliverableUrl?: string;
  readonly review?: Readonly<{
    decision: "approved" | "rework_required";
    reviewRound?: ApprovalReviewRound;
    comment?: string;
    extendDeadline?: boolean;
  }>;
  readonly rejectionAction?: "assignment_decline";
  readonly newAssigneeMemberId?: string;
  readonly reason?: string;
  readonly confirmationActionLogId?: string;
}

export interface BitableStatusIntentInput {
  readonly taskId: string;
  readonly currentStatus: TaskStatus;
  readonly desiredStatus: TaskStatus;
  readonly context: TaskSyncStatusIntentContext;
}

function rejected(
  code: TaskSyncTaskCommandRejectionCode,
  reason: string,
): TaskSyncTaskCommandDecision {
  return { kind: "rejected", code, reason };
}

function nonBlank(value: string | null | undefined): value is string {
  return value != null && value.trim().length > 0;
}

function confirmationId(
  context: TaskSyncStatusIntentContext,
): string | TaskSyncTaskCommandDecision {
  if (!nonBlank(context.confirmationActionLogId)) {
    return rejected("confirmation_required", "该任务命令缺少已执行的确认记录");
  }
  return context.confirmationActionLogId;
}

function dispatchCommand(
  taskId: string,
  dispatch: NonNullable<TaskSyncStatusIntentContext["dispatch"]>,
  confirmationActionLogId: string,
): TaskSyncTaskCommand {
  return {
    type: "dispatch",
    taskId,
    method: dispatch.method,
    ...(dispatch.inviteeMemberId === undefined
      ? {}
      : { inviteeMemberId: dispatch.inviteeMemberId }),
    ...(dispatch.requiredHeadcount === undefined
      ? {}
      : { requiredHeadcount: dispatch.requiredHeadcount }),
    ...(dispatch.role === undefined ? {} : { role: dispatch.role }),
    confirmationActionLogId,
  };
}

function mapDispatchIntent(input: BitableStatusIntentInput): TaskSyncTaskCommandDecision {
  if (input.currentStatus !== "pending_dispatch") {
    return rejected("illegal_source_status", "只有待派发任务可以执行派发命令");
  }
  const dispatch = input.context.dispatch;
  if (!dispatch) return rejected("missing_context", "派发命令缺少 method 和目标上下文");
  if (
    dispatch.method !== "square_claim" &&
    !nonBlank(dispatch.inviteeMemberId)
  ) {
    return rejected("missing_context", "直接指派或邀请确认必须提供目标成员");
  }
  const confirmation = confirmationId(input.context);
  if (typeof confirmation !== "string") return confirmation;
  return { kind: "command", command: dispatchCommand(input.taskId, dispatch, confirmation) };
}

function mapAssignmentAcceptIntent(
  input: BitableStatusIntentInput,
): TaskSyncTaskCommandDecision {
  if (input.currentStatus !== "dispatched_pending_accept") {
    return rejected("illegal_source_status", "只有待接收任务可以接受 assignment");
  }
  if (!nonBlank(input.context.assignmentId)) {
    return rejected("missing_context", "接受任务必须定位唯一 assignment");
  }
  return {
    kind: "command",
    command: {
      type: "respond_assignment",
      taskId: input.taskId,
      assignmentId: input.context.assignmentId,
      decision: "accept",
    },
  };
}

function mapSubmitForReviewIntent(
  input: BitableStatusIntentInput,
): TaskSyncTaskCommandDecision {
  if (
    input.currentStatus !== "accepted_in_progress" &&
    input.currentStatus !== "reworking"
  ) {
    return rejected("illegal_source_status", "当前任务状态不能提交审核");
  }
  if (!nonBlank(input.context.deliverableUrl)) {
    return rejected("missing_context", "提交审核必须提供交付链接");
  }
  const confirmation = confirmationId(input.context);
  if (typeof confirmation !== "string") return confirmation;
  return {
    kind: "command",
    command: {
      type: "submit_for_review",
      taskId: input.taskId,
      deliverableUrl: input.context.deliverableUrl,
      confirmationActionLogId: confirmation,
    },
  };
}

function mapReviewIntent(
  input: BitableStatusIntentInput,
  decision: "approved" | "rework_required",
): TaskSyncTaskCommandDecision {
  if (input.currentStatus !== "pending_review") {
    return rejected("illegal_source_status", "只有待审核任务可以执行审核命令");
  }
  if (
    !input.context.review ||
    input.context.review.decision !== decision ||
    input.context.review.reviewRound === undefined
  ) {
    return rejected("missing_context", "目标状态与明确审核 decision 不一致");
  }
  const confirmation = confirmationId(input.context);
  if (typeof confirmation !== "string") return confirmation;
  return {
    kind: "command",
    command: {
      type: "review",
      taskId: input.taskId,
      decision,
      reviewRound: input.context.review.reviewRound,
      ...(input.context.review.comment === undefined
        ? {}
        : { comment: input.context.review.comment }),
      ...(input.context.review.extendDeadline === undefined
        ? {}
        : { extendDeadline: input.context.review.extendDeadline }),
      confirmationActionLogId: confirmation,
    },
  };
}

function mapAssignmentDeclineIntent(
  input: BitableStatusIntentInput,
): TaskSyncTaskCommandDecision {
  if (input.currentStatus !== "dispatched_pending_accept") {
    return rejected("illegal_source_status", "只有待接收邀请可以执行拒绝命令");
  }
  if (input.context.rejectionAction !== "assignment_decline") {
    return rejected("ambiguous_rejection", "拒绝语义必须明确为 assignment_decline");
  }
  if (!nonBlank(input.context.assignmentId) || !nonBlank(input.context.reason)) {
    return rejected("missing_context", "拒绝邀请必须提供 assignment 和 reason");
  }
  const confirmation = confirmationId(input.context);
  if (typeof confirmation !== "string") return confirmation;
  return {
    kind: "command",
    command: {
      type: "respond_assignment",
      taskId: input.taskId,
      assignmentId: input.context.assignmentId,
      decision: "decline",
      declineReason: input.context.reason,
      confirmationActionLogId: confirmation,
    },
  };
}

function mapReassignIntent(input: BitableStatusIntentInput): TaskSyncTaskCommandDecision {
  if (
    input.currentStatus !== "dispatched_pending_accept" &&
    input.currentStatus !== "accepted_in_progress"
  ) {
    return rejected("illegal_source_status", "当前任务状态不能改派");
  }
  if (!nonBlank(input.context.newAssigneeMemberId) || !nonBlank(input.context.reason)) {
    return rejected("missing_context", "改派必须提供新负责人和 reason");
  }
  const confirmation = confirmationId(input.context);
  if (typeof confirmation !== "string") return confirmation;
  return {
    kind: "command",
    command: {
      type: "reassign",
      taskId: input.taskId,
      newAssigneeMemberId: input.context.newAssigneeMemberId,
      reason: input.context.reason,
      confirmationActionLogId: confirmation,
    },
  };
}

const CANCELLABLE_STATUSES = [
  "pending_dispatch",
  "dispatched_pending_accept",
  "accepted_in_progress",
  "pending_review",
  "reworking",
] as const satisfies readonly TaskStatus[];

function mapCancelIntent(input: BitableStatusIntentInput): TaskSyncTaskCommandDecision {
  if (!CANCELLABLE_STATUSES.some((status) => status === input.currentStatus)) {
    return rejected("illegal_source_status", "当前任务状态不能取消");
  }
  if (!nonBlank(input.context.reason)) {
    return rejected("missing_context", "取消任务必须提供 reason");
  }
  const confirmation = confirmationId(input.context);
  if (typeof confirmation !== "string") return confirmation;
  return {
    kind: "command",
    command: {
      type: "cancel",
      taskId: input.taskId,
      reason: input.context.reason,
      confirmationActionLogId: confirmation,
    },
  };
}

export function mapBitableStatusIntent(
  input: BitableStatusIntentInput,
): TaskSyncTaskCommandDecision {
  if (input.currentStatus === input.desiredStatus) return { kind: "noop" };

  switch (input.desiredStatus) {
    case "pending_dispatch":
    case "archived":
    case "timed_out":
      return rejected("unsupported_target", `${input.desiredStatus} 不能由 Bitable 驱动`);
    case "dispatched_pending_accept":
      return mapDispatchIntent(input);
    case "accepted_in_progress":
      return mapAssignmentAcceptIntent(input);
    case "pending_review":
      return mapSubmitForReviewIntent(input);
    case "completed":
      return mapReviewIntent(input, "approved");
    case "rejected":
      return mapAssignmentDeclineIntent(input);
    case "reassigned":
      return mapReassignIntent(input);
    case "cancelled":
      return mapCancelIntent(input);
    case "reworking":
      return mapReviewIntent(input, "rework_required");
  }
}

export function mapBitableEditableFieldsIntent(input: {
  readonly taskId: string;
  readonly currentStatus: TaskStatus;
  readonly patch: Readonly<{
    deliverableDeadline?: string;
    priority?: TaskPriority;
  }>;
}): TaskSyncTaskCommandDecision {
  if (
    input.patch.deliverableDeadline === undefined &&
    input.patch.priority === undefined
  ) {
    return { kind: "noop" };
  }
  if (input.currentStatus !== "pending_dispatch") {
    return rejected(
      "illegal_source_status",
      "截止时间和优先级只允许在待派发状态通过 ERP 命令修改",
    );
  }
  return {
    kind: "command",
    command: { type: "update_fields", taskId: input.taskId, patch: input.patch },
  };
}

export function mapBitableAssigneeIntent(input: {
  readonly taskId: string;
  readonly currentStatus: TaskStatus;
  readonly currentAssigneeMemberId: string | null;
  readonly desiredAssigneeMemberId: string | null;
  readonly dispatch?: Readonly<{
    method: TaskAssignmentMethod;
    requiredHeadcount?: number;
    role?: TaskAssignmentRole;
  }>;
  readonly reason?: string;
  readonly confirmationActionLogId?: string;
}): TaskSyncTaskCommandDecision {
  if (input.currentAssigneeMemberId === input.desiredAssigneeMemberId) {
    return { kind: "noop" };
  }
  if (!nonBlank(input.desiredAssigneeMemberId)) {
    return rejected("unsupported_target", "现有任务不支持通过 Bitable 清空负责人");
  }

  const context: TaskSyncStatusIntentContext = {
    confirmationActionLogId: input.confirmationActionLogId,
    reason: input.reason,
    newAssigneeMemberId: input.desiredAssigneeMemberId,
  };
  if (input.currentStatus === "pending_dispatch") {
    if (!input.dispatch || input.dispatch.method === "square_claim") {
      return rejected("missing_context", "首次指定负责人必须提供定向派发 method");
    }
    return mapDispatchIntent({
      taskId: input.taskId,
      currentStatus: input.currentStatus,
      desiredStatus: "dispatched_pending_accept",
      context: {
        ...context,
        dispatch: {
          ...input.dispatch,
          inviteeMemberId: input.desiredAssigneeMemberId,
        },
      },
    });
  }
  return mapReassignIntent({
    taskId: input.taskId,
    currentStatus: input.currentStatus,
    desiredStatus: "reassigned",
    context,
  });
}

export function taskSyncCommandRequiresConfirmation(
  command: TaskSyncTaskCommand,
): command is TaskSyncTaskCommand & ConfirmedTaskSyncCommand {
  return "confirmationActionLogId" in command;
}

export function taskSyncTaskCommandActionType(command: TaskSyncTaskCommand): string {
  return `task_sync_${command.type}`;
}

function fingerprintPayload(command: TaskSyncTaskCommand): readonly unknown[] {
  switch (command.type) {
    case "update_fields":
      return [
        command.type,
        command.taskId,
        command.patch.deliverableDeadline ?? null,
        command.patch.priority ?? null,
      ];
    case "dispatch":
      return [
        command.type,
        command.taskId,
        command.method,
        command.inviteeMemberId ?? null,
        command.requiredHeadcount ?? null,
        command.role ?? null,
      ];
    case "respond_assignment":
      return [
        command.type,
        command.taskId,
        command.assignmentId,
        command.decision,
        command.decision === "decline" ? command.declineReason : null,
      ];
    case "submit_for_review":
      return [command.type, command.taskId, command.deliverableUrl];
    case "review":
      return [
        command.type,
        command.taskId,
        command.decision,
        command.reviewRound,
        command.comment ?? null,
        command.extendDeadline ?? null,
      ];
    case "reassign":
      return [
        command.type,
        command.taskId,
        command.newAssigneeMemberId,
        command.reason,
      ];
    case "cancel":
      return [command.type, command.taskId, command.reason];
  }
}

/** 确认事实绑定命令语义与参数；confirmation log id 本身不参与指纹。 */
export function taskSyncTaskCommandFingerprint(command: TaskSyncTaskCommand): string {
  return createHash("sha256").update(JSON.stringify(fingerprintPayload(command))).digest("hex");
}
