// `RecruitmentApplication.status` 状态机守卫 — 《数据模型》§12.1.1。
//
// trap-1 提示（《任务卡》§0.3，逐字）：`status` 字段同名出现在
// `Member`/`Task`/`Equipment`/`BorrowRecord`/`NotificationRecord`/`Project`/
// `KnowledgeItem.publishStatus`/`RecruitmentApplication`/`InviteCode`/
// `BotActionLog` 等十余个实体上但各自状态机独立；禁止写通用 `setStatus()`
// 工具函数跨实体复用。本文件只负责 `RecruitmentApplication.status`，与
// `../auth/invite-code-status.state-machine.ts`（`InviteCode.status`）是两个
// 完全独立的状态机，禁止互相导入、禁止共享守卫函数。
//
// 状态图严格对齐《数据模型》§12.1.1 原文：
//   submitted（飞书表单同步落库）--资料补全--> pending_review
//   pending_review --管理员审批通过--> approved
//   approved --入职码激活/邀请码注册完成--> onboarded（终态）
//   pending_review --审批不通过--> rejected（终态）
import { RecruitmentApplicationStatus } from "./entities/recruitment-application.entity";

const LEGAL_TRANSITIONS: Readonly<
  Record<RecruitmentApplicationStatus, readonly RecruitmentApplicationStatus[]>
> = {
  submitted: ["pending_review"],
  pending_review: ["approved", "rejected"],
  approved: ["onboarded"],
  rejected: [],
  onboarded: [],
};

export class IllegalRecruitmentApplicationStatusTransitionError extends Error {
  constructor(from: RecruitmentApplicationStatus, to: RecruitmentApplicationStatus) {
    super(
      `RecruitmentApplication.status 非法迁移：不能从 '${from}' 迁到 '${to}'（《数据模型》§12.1.1）`,
    );
    this.name = "IllegalRecruitmentApplicationStatusTransitionError";
  }
}

/** 判据：《数据模型》§12.1.1 状态图是否允许 `from -> to` 这条弧。 */
export function assertRecruitmentApplicationStatusTransitionLegal(
  from: RecruitmentApplicationStatus,
  to: RecruitmentApplicationStatus,
): void {
  if (!LEGAL_TRANSITIONS[from].includes(to)) {
    throw new IllegalRecruitmentApplicationStatusTransitionError(from, to);
  }
}
