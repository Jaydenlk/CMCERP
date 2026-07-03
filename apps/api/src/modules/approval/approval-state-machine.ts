// `ApprovalRecord.decision` 状态机守卫 — 《数据模型》§13.1/§13.1.1。
//
// trap-4 提示（《任务卡》§0.3）：`ApprovalRecord.decision`（本文件）与
// `Task.status`（`../task/task-state-machine.ts`）是两个独立层，一次审批
// 决策不一定改变 `Task.status`（如项目组长初审通过只流转到终审环节，不改
// `Task.status`）——本文件与调用方 `../task/task.service.ts` 均不得把两者
// 字段直接映射复制，`Task.status` 的实际迁移仍必须经
// `../task/task-state-machine.ts` 的 `transition()`，本文件不导入、不复用
// 该文件的任何符号。
//
// PRD §4.2.1"注 2"红线：`subjectType='task_self_creation'`（干事自建任务
// 立项审批）与"创意视频交付须部长+指导老师双审、指导老师不可用时主席可
// 代审"（交付终审环节）是两件不同的事，双审/代审规则严禁用于立项审批。
// 本文件把这条红线固化为 `LEGAL_REVIEW_ROUNDS_BY_SUBJECT_TYPE` 映射表与
// `assertChairDeputyFlagLegal()`，不给调用方"混用两套口径"的空子。
import { ApprovalDecision, ApprovalReviewRound, ApprovalSubjectType } from "./entities/approval-record.entity";

/**
 * 每个 `subjectType` 合法的 `reviewRound` 子集——《数据模型》§13.1
 * `reviewRound` 列约束逐字对齐：
 *   - `task_self_creation` 恒为 `sole_by_department_head`（严格限定部长本人，
 *     不得扩大至指导老师/主席，PRD §4.2.1）。
 *   - `task_delivery_review`（公差/项目内任务交付审核）含两轮：项目组长
 *     初审（`initial_by_project_leader`，仅项目内任务需要）+ 单一终审
 *     （`final_by_department_head`，终审人可以是部长也可以是指导老师，
 *     round 名称不因终审人身份而变化，身份落在 `approverMemberId`）。
 *   - `creative_video_dual_review`（创意视频交付双审）含两轮，均为终审：
 *     `final_by_department_head` + `final_by_instructor_or_chair_deputy`，
 *     两条独立记录都需 `approved` 才算双审齐全（见 `../approval.service.ts`
 *     `evaluateCreativeVideoDualReviewCompletion()`）。项目内创意视频任务的
 *     组长初审仍归口在 `task_delivery_review`
 *     的 `initial_by_project_leader`（不在本 subjectType 下重复建模，见交付
 *     报告"关键决定"一节——文档未逐字给出两者组合方式，此为执行期设计决定）。
 *   - `equipment_borrow`/`recruitment_onboarding`：各自恒定单一
 *     reviewRound，供 T18/招新任务落地对应模块后复用。
 */
export const LEGAL_REVIEW_ROUNDS_BY_SUBJECT_TYPE: Readonly<
  Record<ApprovalSubjectType, readonly ApprovalReviewRound[]>
> = {
  task_self_creation: ["sole_by_department_head"],
  task_delivery_review: ["initial_by_project_leader", "final_by_department_head"],
  creative_video_dual_review: ["final_by_department_head", "final_by_instructor_or_chair_deputy"],
  equipment_borrow: ["sole_by_equipment_manager_or_department_head"],
  recruitment_onboarding: ["sole_by_department_head_or_instructor_chair"],
};

/**
 * `rework_required` 仅适用于交付审核两个 subjectType（《数据模型》§13.1.1
 * 原文"pending（仅 subjectType='task_delivery_review'/
 * 'creative_video_dual_review'）--要求返工--> rework_required"）。
 * `rejected` 未标注"仅"字样，通用于全部 subjectType（立项审批"部长可直接
 * 驳回"、设备借用驳回、招新驳回均可用，见《接口》§3.5/§3.11）——但
 * `task_delivery_review`/`creative_video_dual_review` 场景下 `rejected` 是否
 * 可用，由调用方 `../task/task.service.ts` 按 `Task.status` 自身状态机
 * 独立把关（`pending_review` 无 `rejected` 出弧，见 `task-state-machine.ts`
 * `LEGAL_TRANSITIONS`），本文件不重复该限制，两处判据各自独立、互不代替。
 */
const REWORK_ALLOWED_SUBJECT_TYPES: readonly ApprovalSubjectType[] = [
  "task_delivery_review",
  "creative_video_dual_review",
];

export class ApprovalIllegalReviewRoundError extends Error {
  constructor(subjectType: ApprovalSubjectType, reviewRound: ApprovalReviewRound) {
    super(`ApprovalRecord.reviewRound 非法：subjectType='${subjectType}' 不允许 reviewRound='${reviewRound}'`);
    this.name = "ApprovalIllegalReviewRoundError";
  }
}

export class ApprovalIllegalDecisionError extends Error {
  constructor(subjectType: ApprovalSubjectType, decision: ApprovalDecision) {
    super(`ApprovalRecord.decision 非法：subjectType='${subjectType}' 不允许 decision='${decision}'`);
    this.name = "ApprovalIllegalDecisionError";
  }
}

export class ApprovalCommentRequiredError extends Error {
  constructor() {
    super("ApprovalRecord.comment 必填：decision 为 rejected/rework_required 时必须说明理由");
    this.name = "ApprovalCommentRequiredError";
  }
}

export class ApprovalChairDeputyFlagIllegalError extends Error {
  constructor() {
    super(
      "ApprovalRecord.isChairDeputyForInstructor 非法：仅 reviewRound='final_by_instructor_or_chair_deputy'（交付终审环节）可置 true，禁止用于立项审批等其余场景（PRD §4.2.1/§4.2.10）",
    );
    this.name = "ApprovalChairDeputyFlagIllegalError";
  }
}

/** 判据：`reviewRound` 必须在对应 `subjectType` 的合法子集内（trap-4 关联判据）。 */
export function assertReviewRoundLegalForSubjectType(
  subjectType: ApprovalSubjectType,
  reviewRound: ApprovalReviewRound,
): void {
  if (!LEGAL_REVIEW_ROUNDS_BY_SUBJECT_TYPE[subjectType].includes(reviewRound)) {
    throw new ApprovalIllegalReviewRoundError(subjectType, reviewRound);
  }
}

/** 判据：`rework_required` 仅交付审核两个 subjectType 可用。 */
export function assertDecisionLegalForSubjectType(
  subjectType: ApprovalSubjectType,
  decision: ApprovalDecision,
): void {
  if (decision === "rework_required" && !REWORK_ALLOWED_SUBJECT_TYPES.includes(subjectType)) {
    throw new ApprovalIllegalDecisionError(subjectType, decision);
  }
}

/** 判据：《数据模型》§13.1 `comment` 列约束——`rejected`/`rework_required` 必填理由。 */
export function assertCommentRequiredForDecision(
  decision: ApprovalDecision,
  comment: string | null | undefined,
): void {
  if ((decision === "rejected" || decision === "rework_required") && !comment) {
    throw new ApprovalCommentRequiredError();
  }
}

/** 判据：`isChairDeputyForInstructor=true` 只能出现在交付终审的指导老师/主席轮次。 */
export function assertChairDeputyFlagLegal(
  reviewRound: ApprovalReviewRound,
  isChairDeputyForInstructor: boolean,
): void {
  if (isChairDeputyForInstructor && reviewRound !== "final_by_instructor_or_chair_deputy") {
    throw new ApprovalChairDeputyFlagIllegalError();
  }
}
