// `ApprovalRecord`（审批域通用横切实体）— 《数据模型》§13.1
// （PRD §4.2.1/§4.2.10/§4.5/§4.13）。
//
// 承载四类场景（PRD §4.2.1"注2"明确写死，严禁在字段口径上互相混用）：
//   1. 干事自建任务立项审批（`subjectType='task_self_creation'`）——审批人
//      严格限定部长本人，禁止扩大为指导老师/主席代审（此代审规则仅适用于
//      交付终审环节，trap-4 关联判据，见 `../approval.service.ts`
//      `assertTaskSelfCreationApproverIsStrictDepartmentHead()`）。
//   2. 公差/项目内任务交付审核（`subjectType='task_delivery_review'`，含
//      `initial_by_project_leader` 初审与 `final_by_department_head` 终审
//      两个 reviewRound）。
//   3. 创意视频交付双审（`subjectType='creative_video_dual_review'`，
//      `final_by_department_head` + `final_by_instructor_or_chair_deputy`
//      两条独立记录都需 `approved` 才算齐全，见 `../approval.service.ts`
//      `evaluateCreativeVideoDualReviewCompletion()`）。
//   4. 高价值设备借用审批 / 新人入职审批——`equipment_borrow`/
//      `recruitment_onboarding`，字段已按《数据模型》§13.1 预留，供 T18/招新
//      任务落地对应模块后复用本实体与 `ApprovalService`（不复制状态机逻辑）。
//
// `subjectId` 使用弱引用（字符串存目标 id）而非强类型 `LINK`——《数据模型》
// §13.1 原文："本实体为跨五种目标表的多态审批记录……在此处对'1:1 对齐'作
// 唯一例外处理"，故本文件不为 `subjectId` 建外键约束、不建 `@ManyToOne`
// 关系，禁止任何后续任务为图省事补一个"部分外键"（那会破坏多态设计的
// 前提——`subjectId` 可能指向 `tasks`/`borrow_records`/
// `recruitment_applications` 三张异构表中的任意一张）。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { Member } from "../../org/entities/member.entity";

export type ApprovalSubjectType =
  | "task_self_creation"
  | "task_delivery_review"
  | "creative_video_dual_review"
  | "equipment_borrow"
  | "recruitment_onboarding";

/**
 * 审批轮次——每个 `subjectType` 只能出现文档规定的固定子集，映射表见
 * `../approval-state-machine.ts` 的 `LEGAL_REVIEW_ROUNDS_BY_SUBJECT_TYPE`
 * （trap-4 关联判据，禁止在业务代码里绕过该映射表直接拼装任意组合）。
 */
export type ApprovalReviewRound =
  | "initial_by_project_leader"
  | "final_by_department_head"
  | "final_by_instructor_or_chair_deputy"
  | "sole_by_department_head"
  | "sole_by_equipment_manager_or_department_head"
  | "sole_by_department_head_or_instructor_chair";

/**
 * `decision` 状态机取值集合——《数据模型》§13.1.1。守卫逻辑（`rejected`/
 * `rework_required` 的适用范围、`comment`/`decidedAt` 必填判据）见
 * `../approval-state-machine.ts`，本实体只声明取值集合与列约束。
 */
export type ApprovalDecision = "pending" | "approved" | "rejected" | "rework_required";

@Entity("approval_records")
@Index("idx_approval_records_subject", ["subjectType", "subjectId"])
@Index("idx_approval_records_approver_decision", ["approverMemberId", "decision"])
export class ApprovalRecord {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({
    type: "enum",
    enum: [
      "task_self_creation",
      "task_delivery_review",
      "creative_video_dual_review",
      "equipment_borrow",
      "recruitment_onboarding",
    ],
    enumName: "approval_subject_type_enum",
  })
  subjectType!: ApprovalSubjectType;

  /** 弱引用（`Task.id`/`BorrowRecord.id`/`RecruitmentApplication.id` 之一），刻意不建 FK，见文件头注释。 */
  @Column({ type: "varchar", length: 100 })
  subjectId!: string;

  @Column({
    type: "enum",
    enum: [
      "initial_by_project_leader",
      "final_by_department_head",
      "final_by_instructor_or_chair_deputy",
      "sole_by_department_head",
      "sole_by_equipment_manager_or_department_head",
      "sole_by_department_head_or_instructor_chair",
    ],
    enumName: "approval_review_round_enum",
  })
  reviewRound!: ApprovalReviewRound;

  @Column({ type: "uuid" })
  approverMemberId!: string;

  /** 必填 PERSON 字段，写入时刻必然指向真实存在的 `Member`（同 `RoleAssignment.assignedByMemberId` 先例），故建 FK；`RESTRICT` 而非 `SET NULL`——本字段不可为空，与 `Task.createdByMemberId`/`taskTypeId` 同一处理手法。 */
  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "approverMemberId" })
  approver!: Member;

  /**
   * 默认 `false`；`reviewRound='final_by_instructor_or_chair_deputy'` 且
   * 审批人为主席代审时置 `true`（仅限交付终审环节，禁止用于立项审批，
   * PRD §4.2.1/§4.2.10）。合法性校验见
   * `../approval-state-machine.ts` `assertChairDeputyFlagLegal()`。
   */
  @Column({ type: "boolean", default: false })
  isChairDeputyForInstructor!: boolean;

  @Column({
    type: "enum",
    enum: ["pending", "approved", "rejected", "rework_required"],
    enumName: "approval_decision_enum",
    default: "pending",
  })
  decision!: ApprovalDecision;

  /** `decision` 属于 `rejected`/`rework_required` 时必填（业务层校验职责，见 `approval-state-machine.ts`）。 */
  @Column({ type: "text", nullable: true })
  comment!: string | null;

  /** `decision != 'pending'` 时必填（本仓库落地的全部创建路径均"创建即决策"，见 `../approval.service.ts` 头部注释，故实践中与 `createdAt` 相同）。 */
  @Column({ type: "timestamptz", nullable: true })
  decidedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
