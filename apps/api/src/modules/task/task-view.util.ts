// `task/` 视图映射 — 供 `task.service.ts` 各方法组装响应体，集中控制对外
// 暴露的字段集合（与 `../org/member-roster-view.util.ts` 同样的设计思路）。
import { Task } from "./entities/task.entity";
import { TaskAssignment } from "./entities/task-assignment.entity";
import { TaskStateLog } from "./entities/task-state-log.entity";
import { TaskChecklistItem } from "./entities/task-checklist-item.entity";

export function toTaskView(task: Task) {
  return {
    id: task.id,
    taskNo: task.taskNo,
    title: task.title,
    description: task.description,
    taskTypeId: task.taskTypeId,
    projectId: task.projectId,
    shootStartAt: task.shootStartAt,
    shootLocation: task.shootLocation,
    deliverableType: task.deliverableType,
    deliverableCount: task.deliverableCount,
    deliverableFormat: task.deliverableFormat,
    deliverableDeadline: task.deliverableDeadline,
    deliverableUsage: task.deliverableUsage,
    priority: task.priority,
    requiredHeadcount: task.requiredHeadcount,
    requiredSkillTags: task.requiredSkillTags,
    requiredEquipmentIds: task.requiredEquipmentIds,
    requesterContact: task.requesterContact,
    originalVideoUrl: task.originalVideoUrl,
    cloudDriveLink: task.cloudDriveLink,
    sourceChannel: task.sourceChannel,
    createdByMemberId: task.createdByMemberId,
    status: task.status,
    progressStage: task.progressStage,
    reworkCount: task.reworkCount,
    currentReworkSourceApprovalId: task.currentReworkSourceApprovalId,
    deadlineExtendedOnRework: task.deadlineExtendedOnRework,
    requiresApprovalToPublish: task.requiresApprovalToPublish,
    retentionArchivedAt: task.retentionArchivedAt,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

export function toAssignmentView(assignment: TaskAssignment) {
  return {
    id: assignment.id,
    taskId: assignment.taskId,
    method: assignment.method,
    assignedByMemberId: assignment.assignedByMemberId,
    inviteeMemberId: assignment.inviteeMemberId,
    claimedByMemberId: assignment.claimedByMemberId,
    role: assignment.role,
    recommendationReason: assignment.recommendationReason,
    confirmStatus: assignment.confirmStatus,
    declineReason: assignment.declineReason,
    isReasonableDecline: assignment.isReasonableDecline,
    confirmDeadline: assignment.confirmDeadline,
  };
}

/**
 * 返修新增（AUDIT-WIRE-A.md §4.2）：`GET /tasks` 此前不 join `TaskAssignment`，
 * `real-task-api-client.ts` 的 `adaptRealTask()` 因此只能编造占位
 * `assignment`/`currentHolderMemberId`（`awaiting_confirmation` 固定值），
 * mobile-portal 试点页面显示的持有人/接单状态与真实数据无关。
 *
 * 本函数把 `toTaskView()` 的任务字段与该任务名下的 assignment 列表组装成
 * 一个列表项视图：`assignment` 取"最新一条"（按 `createdAt` 倒序第一条，
 * 与《数据模型》§4.3 语义一致——一次改派会产生新的 TaskAssignment 记录，
 * 最新一条代表当前有效的派发/邀请状态，历史记录不通过这个字段暴露，
 * 需要完整历史应查 `GET /tasks/:id/state-logs` 或未来的 assignment 专用
 * 端点）；`currentHolderMemberId` 复用 `getConfirmedHolderIds()` 同一套
 * "confirmStatus=confirmed 的受邀人/抢单人"判据（取第一个，通常同一时刻
 * 只有一个 confirmed 持有人），无 confirmed 记录时为 `null`（诚实反映"尚未
 * 有人接单"，不编造）。
 */
export function toTaskListItemView(
  task: Task,
  assignments: TaskAssignment[],
): ReturnType<typeof toTaskView> & {
  currentHolderMemberId: string | null;
  assignment: ReturnType<typeof toAssignmentView> | null;
} {
  const sorted = assignments
    .slice()
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const latest = sorted[0] ?? null;
  const confirmedHolder =
    sorted.find((a) => a.confirmStatus === "confirmed") ?? null;
  const currentHolderMemberId = confirmedHolder
    ? (confirmedHolder.inviteeMemberId ?? confirmedHolder.claimedByMemberId ?? null)
    : null;

  return {
    ...toTaskView(task),
    currentHolderMemberId,
    assignment: latest ? toAssignmentView(latest) : null,
  };
}

export function toStateLogView(log: TaskStateLog) {
  return {
    id: log.id,
    taskId: log.taskId,
    fromStatus: log.fromStatus,
    toStatus: log.toStatus,
    triggeredByMemberId: log.triggeredByMemberId,
    triggerSource: log.triggerSource,
    reason: log.reason,
    createdAt: log.createdAt,
  };
}

export function toChecklistItemView(item: TaskChecklistItem) {
  return {
    id: item.id,
    taskId: item.taskId,
    title: item.title,
    sourceKnowledgeItemId: item.sourceKnowledgeItemId,
    isDone: item.isDone,
    sortOrder: item.sortOrder,
  };
}
