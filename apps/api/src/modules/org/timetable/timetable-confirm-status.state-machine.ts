// `TimetableSubmission.confirmStatus` 状态机守卫 — 《数据模型》§3.2.1。
//
// trap-2 提示（《任务卡》§0.3）：`confirmStatus` 同名也出现在
// `TaskAssignment.confirmStatus`（任务邀请确认，《数据模型》§4.3，T11 范围），
// 两套枚举值与迁移规则完全不同，禁止合并成同一枚举或共享同一 Guard；
// 本文件仅负责 `TimetableSubmission.confirmStatus`。
import { TimetableConfirmStatus } from "./entities/timetable-submission.entity";

/**
 * 合法迁移表，严格对齐 §3.2.1 迁移图（与 §15 状态机总表口径一致）：
 *   pending_confirmation --本人确认无误--> confirmed（终态）
 *   pending_confirmation --标记有误--> flagged_incorrect
 *   flagged_incorrect --部长/管理员人工修正后重新回显--> pending_confirmation
 * `corrected` 未出现在本迁移图中（见实体文件顶部注释的文档口径说明），
 * 此处保守地不赋予其任何合法迁出目标。
 */
const LEGAL_TRANSITIONS: Readonly<
  Record<TimetableConfirmStatus, readonly TimetableConfirmStatus[]>
> = {
  pending_confirmation: ["confirmed", "flagged_incorrect"],
  flagged_incorrect: ["pending_confirmation"],
  confirmed: [], // 终态
  corrected: [],
};

export class IllegalTimetableConfirmStatusTransitionError extends Error {
  constructor(from: TimetableConfirmStatus, to: TimetableConfirmStatus) {
    super(`TimetableSubmission.confirmStatus 非法迁移：${from} -> ${to}`);
    this.name = "IllegalTimetableConfirmStatusTransitionError";
  }
}

export function assertTimetableConfirmStatusTransition(
  from: TimetableConfirmStatus,
  to: TimetableConfirmStatus,
): void {
  const allowedTargets = LEGAL_TRANSITIONS[from];
  if (!allowedTargets.includes(to)) {
    throw new IllegalTimetableConfirmStatusTransitionError(from, to);
  }
}

/**
 * 判据（《数据模型》§3.2.1 判据段，机械可判定）：任何 `confirmStatus !=
 * 'confirmed'` 的 `TimetableSubmission` 关联的 `TimetableSlot`，在派活比对/
 * 排班查询结果中必须携带 `unconfirmed: true` 标注，不得被静默当作已确认
 * 数据使用（对应《架构》§5 危险区 `org/timetable/` 不变量）。
 */
export function isTimetableSubmissionUnconfirmed(
  status: TimetableConfirmStatus,
): boolean {
  return status !== "confirmed";
}
