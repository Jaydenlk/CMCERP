// `approval/` 视图映射 — 同 `../task/task-view.util.ts` 同一设计思路。
import { ApprovalRecord } from "./entities/approval-record.entity";

export function toApprovalView(record: ApprovalRecord) {
  return {
    id: record.id,
    subjectType: record.subjectType,
    subjectId: record.subjectId,
    reviewRound: record.reviewRound,
    approverMemberId: record.approverMemberId,
    isChairDeputyForInstructor: record.isChairDeputyForInstructor,
    decision: record.decision,
    comment: record.comment,
    decidedAt: record.decidedAt,
    createdAt: record.createdAt,
  };
}
