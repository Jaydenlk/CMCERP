// `ContributionLedgerEntry`（贡献度流水）实体 — 《数据模型》§8.1（PRD §4.6）。
//
// 红线（《任务卡》T20"禁止触碰清单"逐条对应实现位置）：
// 1. "合理拒绝（`isReasonableDecline=true`）不得计入接单率负面统计——禁止为
//    该事件生成 `isNegative=true` 的流水记录" —— 由调用方（`../scoring.ts`
//    `computeTaskCompletionEntries()`）在生成本表记录前判断，本文件只声明
//    字段结构，不重复展开判断逻辑。
// 2. "接力任务贡献必须按段独立计入（依赖 `HoldingTraceRecord`），不得整体
//    记给最后一人" —— `sourceHoldingTraceId` 字段即为按段计入的落点，见
//    `../scoring.ts` `computeHandoffSegmentEntries()`。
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
import { Task } from "../../task/entities/task.entity";
import { HoldingTraceRecord } from "../../handoff/entities/holding-trace-record.entity";

/** 贡献来源，《数据模型》§8.1 ENUM-1 字面值集合，不得增删改。 */
export type ContributionSourceType =
  | "task_completion"
  | "project_participation"
  | "handoff_segment"
  | "sop_authoring"
  | "onboarding_mentor"
  | "duty_shift"
  | "equipment_maintenance";

/** 评分来源角色（区分双审哪一方评分），《数据模型》§8.1 ENUM-1。 */
export type ContributionRatingRole = "department_head" | "instructor_or_chair_deputy";

/** 计分时使用的权重快照——`ContributionWeightConfig` 各维度在计分时刻的取值，供审计/回归测试比对（不同步飞书）。 */
export interface ContributionWeightSnapshot {
  difficulty: number;
  quality: number;
  timeliness: number;
  role: number;
}

@Entity("contribution_ledger_entries")
@Index("idx_contribution_ledger_member_created", ["memberId", "createdAt"])
@Index("idx_contribution_ledger_source_task", ["sourceTaskId"])
export class ContributionLedgerEntry {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  memberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  @Column({
    type: "enum",
    enum: [
      "task_completion",
      "project_participation",
      "handoff_segment",
      "sop_authoring",
      "onboarding_mentor",
      "duty_shift",
      "equipment_maintenance",
    ],
    enumName: "contribution_source_type_enum",
  })
  sourceType!: ContributionSourceType;

  /** `sourceType='task_completion'`/`'handoff_segment'` 时必填（业务层校验职责）。 */
  @Column({ type: "uuid", nullable: true })
  sourceTaskId!: string | null;

  @ManyToOne(() => Task, { onDelete: "RESTRICT", nullable: true })
  @JoinColumn({ name: "sourceTaskId" })
  sourceTask!: Task | null;

  /** `sourceType='handoff_segment'` 时必填——接力任务按段独立计入，不整体记给最后一人（PRD §4.3/§4.6）。 */
  @Column({ type: "uuid", nullable: true })
  sourceHoldingTraceId!: string | null;

  @ManyToOne(() => HoldingTraceRecord, { onDelete: "RESTRICT", nullable: true })
  @JoinColumn({ name: "sourceHoldingTraceId" })
  sourceHoldingTrace!: HoldingTraceRecord | null;

  /** 原始分（计入权重前）。 */
  @Column({ type: "numeric", precision: 10, scale: 4 })
  rawScore!: number;

  /**
   * 计分时使用的权重快照——`[能力缺口]`：不同步飞书，仅系统内审计用
   * （《数据模型》§8.1），权重变更需有回归测试快照，对齐《架构》§5。
   */
  @Column({ type: "jsonb" })
  weightSnapshot!: ContributionWeightSnapshot;

  /** 加权后最终分。 */
  @Column({ type: "numeric", precision: 10, scale: 4 })
  weightedScore!: number;

  /** 审核人评分，选填；创意视频含双审评分，`ratingRole` 区分部长/指导老师来源。 */
  @Column({ type: "int", nullable: true })
  qualityRating!: number | null;

  /** `qualityRating` 非空时必填。 */
  @Column({
    type: "enum",
    enum: ["department_head", "instructor_or_chair_deputy"],
    enumName: "contribution_rating_role_enum",
    nullable: true,
  })
  ratingRole!: ContributionRatingRole | null;

  /** 默认 `false`（爽约/逾期扣分为 `true`）；合理拒绝不产生本表记录（PRD §4.2.5/§4.6 判据）。 */
  @Column({ type: "boolean", default: false })
  isNegative!: boolean;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
