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
