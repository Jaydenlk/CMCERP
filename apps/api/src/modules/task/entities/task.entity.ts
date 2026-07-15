// `Task`（任务，核心实体）— 《数据模型》§4.2（PRD §4.2.2/§4.2.7）。
//
// trap-1 提示（《任务卡》§0.3）：`status` 字段同名出现在十余个实体上但各自状态机
// 独立；本实体 `status` 的唯一状态机守卫在 `../task-state-machine.ts`，禁止在
// 其余业务代码任意位置直写本枚举值绕过 `transition()`。
// trap-7 提示：本实体 `priority` 字段取值含 `high`，与 `BotActionLog.riskLevel`
// （仅 `low`/`high`）语义完全不同，两者互不导入、互不复用。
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
import { Project } from "../../project/entities/project.entity";
import { TaskType } from "./task-type.entity";
import { ApprovalRecord } from "../../approval/entities/approval-record.entity";

/**
 * `Task.status` 状态机取值集合 — 严格对齐《数据模型》§4.2.1 状态图原文，
 * 禁止执行期改写/优化命名。守卫方法见 `../task-state-machine.ts`。
 *
 * 主线：pending_dispatch → dispatched_pending_accept → accepted_in_progress
 *       → pending_review → completed → archived
 * 异常态（可从对应活跃态迁入）：rejected / reassigned / timed_out / cancelled
 * 返工态（仅从 pending_review 迁入，回到 pending_review 结束）：reworking
 */
export type TaskStatus =
  | "pending_dispatch"
  | "dispatched_pending_accept"
  | "accepted_in_progress"
  | "pending_review"
  | "completed"
  | "archived"
  | "rejected"
  | "reassigned"
  | "timed_out"
  | "cancelled"
  | "reworking";

export const TASK_STATUSES = [
  "pending_dispatch",
  "dispatched_pending_accept",
  "accepted_in_progress",
  "pending_review",
  "completed",
  "archived",
  "rejected",
  "reassigned",
  "timed_out",
  "cancelled",
  "reworking",
] as const satisfies readonly TaskStatus[];

/** 进度条阶段 — 与 `status` 状态机字段相互独立维护，禁止联动（PRD §4.2.7）。 */
export type TaskProgressStage =
  | "pre_communication"
  | "shooting"
  | "rough_cut"
  | "fine_cut"
  | "delivery";

export type TaskPriority = "urgent" | "high" | "medium" | "low";

export const TASK_PRIORITIES = [
  "urgent",
  "high",
  "medium",
  "low",
] as const satisfies readonly TaskPriority[];

export type TaskSourceChannel =
  | "wechat_forward"
  | "staff_self_created"
  | "bot_dialogue"
  | "web_manual"
  | "feishu_form";

/**
 * `requiredSkillTags`（ENUM-N，多选）取值集合，与 `MemberSkill.skillTag`
 * （`../../org/entities/member-skill.entity.ts`）同一 17 项技能标签字面量，
 * 用于 PRD §4.2.4"技能匹配"推荐算法比对。此处**有意不复用** org 模块的
 * pg 枚举类型（`member_skill_tag_enum`），而是在 task 模块内声明独立同值枚举
 * `task_required_skill_tag_enum`：《数据模型》§4.2 未显式声明两者共享同一
 * DB 级类型，为避免 task 迁移与 org 迁移产生跨模块 pg 类型耦合（任一方修改
 * 该字典都会牵连另一模块的迁移历史），保持两个模块的 schema 独立可演进；
 * 值集合一致性由测试/评审人工核对维护（见交付报告"关键决定"一节）。
 */
export type TaskRequiredSkillTag =
  | "人像"
  | "活动跟拍"
  | "纪实"
  | "风光"
  | "产品"
  | "证件合影"
  | "采访"
  | "延时"
  | "航拍"
  | "Vlog"
  | "直播导播"
  | "修图"
  | "调色"
  | "剪辑"
  | "字幕"
  | "动效包装"
  | "音频";

@Entity("tasks")
@Index("idx_tasks_status_deadline", ["status", "deliverableDeadline"])
@Index("idx_tasks_project_status", ["projectId", "status"])
@Index("idx_tasks_created_by", ["createdByMemberId"])
export class Task {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  /** AUTO-NO：服务端生成的业务编号（生成逻辑属任务创建服务层职责，非本任务范围）。 */
  @Index("idx_tasks_task_no", { unique: true })
  @Column({ type: "varchar", length: 50, unique: true })
  taskNo!: string;

  @Column({ type: "varchar", length: 200 })
  title!: string;

  @Column({ type: "text", nullable: true })
  description!: string | null;

  @Column({ type: "uuid" })
  taskTypeId!: string;

  @ManyToOne(() => TaskType, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "taskTypeId" })
  taskType!: TaskType;

  /**
   * T19 回填（`Project` 实体落地后由本次改动补充 `@ManyToOne` 关系，与 T02
   * 对 `AvailabilityOverride.sourceTaskId` 的处理先例一致）：项目被删除时
   * 仅解除关联、不级联删除任务本身（`ON DELETE SET NULL`）——任务是否挂靠
   * 某专项小组是可选的软分组关系，`Project` 硬删除（现实中极少发生，正常
   * 走 §6.1.1 `active→closed→archived` 状态机而非物理删除）不应连带清空
   * 已存在的任务记录，与 `AvailabilityOverride.sourceTaskId`
   * "任务被删除时仅解除关联"的裁量理由同一精神。
   */
  @Column({ type: "uuid", nullable: true })
  projectId!: string | null;

  @ManyToOne(() => Project, (project) => project.tasks, {
    onDelete: "SET NULL",
    nullable: true,
  })
  @JoinColumn({ name: "projectId" })
  project!: Project | null;

  @Column({ type: "timestamptz" })
  shootStartAt!: Date;

  @Column({ type: "varchar", length: 200 })
  shootLocation!: string;

  @Column({ type: "varchar", length: 100 })
  deliverableType!: string;

  @Column({ type: "int", nullable: true })
  deliverableCount!: number | null;

  @Column({ type: "varchar", length: 100, nullable: true })
  deliverableFormat!: string | null;

  @Column({ type: "timestamptz" })
  deliverableDeadline!: Date;

  @Column({ type: "varchar", length: 200, nullable: true })
  deliverableUsage!: string | null;

  @Column({
    type: "enum",
    enum: TASK_PRIORITIES,
    enumName: "task_priority_enum",
  })
  priority!: TaskPriority;

  @Column({ type: "int", default: 1 })
  requiredHeadcount!: number;

  @Column({
    type: "enum",
    enum: [
      "人像",
      "活动跟拍",
      "纪实",
      "风光",
      "产品",
      "证件合影",
      "采访",
      "延时",
      "航拍",
      "Vlog",
      "直播导播",
      "修图",
      "调色",
      "剪辑",
      "字幕",
      "动效包装",
      "音频",
    ],
    enumName: "task_required_skill_tag_enum",
    array: true,
    nullable: true,
  })
  requiredSkillTags!: TaskRequiredSkillTag[] | null;

  /**
   * `Equipment` 实体已在 `apps/api/src/modules/equipment/entities/equipment.entity.ts`
   * 落地（T18 已完成）。本字段仍是裸 `uuid[]` 数组列而非真实
   * `@ManyToMany`/`@JoinTable` 关联——这是有意保留的技术债（与
   * `MemberSkill.equipmentProficiencyTags` 对开放式多值列的处理手法一致），
   * 升级为真实关联表属产品功能升级而非文档卫生，非本卡范围，需另开卡评估。
   */
  @Column({ type: "uuid", array: true, nullable: true })
  requiredEquipmentIds!: string[] | null;

  @Column({ type: "varchar", length: 200, nullable: true })
  requesterContact!: string | null;

  /** `taskType.requiresOriginalVideoUrl=true` 时必填（业务层校验职责）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  originalVideoUrl!: string | null;

  @Column({ type: "varchar", length: 500, nullable: true })
  cloudDriveLink!: string | null;

  @Column({
    type: "enum",
    enum: [
      "wechat_forward",
      "staff_self_created",
      "bot_dialogue",
      "web_manual",
      "feishu_form",
    ],
    enumName: "task_source_channel_enum",
  })
  sourceChannel!: TaskSourceChannel;

  @Column({ type: "uuid" })
  createdByMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "createdByMemberId" })
  createdByMember!: Member;

  /** 唯一状态写入入口：`../task-state-machine.ts` 的 `transition()`。 */
  @Column({
    type: "enum",
    enum: TASK_STATUSES,
    enumName: "task_status_enum",
    default: "pending_dispatch",
  })
  status!: TaskStatus;

  /** 进度条阶段，独立于 `status` 维护，禁止联动（PRD §4.2.7）。 */
  @Column({
    type: "enum",
    enum: ["pre_communication", "shooting", "rough_cut", "fine_cut", "delivery"],
    enumName: "task_progress_stage_enum",
    default: "pre_communication",
  })
  progressStage!: TaskProgressStage;

  /** 每次进入返工态自增，由 `transition()` 维护，不得在其余业务代码直写。 */
  @Column({ type: "int", default: 0 })
  reworkCount!: number;

  /**
   * 仅当前处于返工态时必填，指向触发返工的 `ApprovalRecord`（返工来源标记，
   * PRD §4.2.7）。不变量校验见 `../task-state-machine.ts` 的
   * `assertTaskReworkInvariant()`。
   *
   * T13 落地 `ApprovalRecord` 后补充本 `@ManyToOne` 关系 + FK（`ON DELETE
   * SET NULL`，返工来源记录被清理不应连坐删除本条业务任务，同
   * `AvailabilityOverride.sourceTask` 对 `Task` 的既有处理先例，见该实体
   * 文件头注释），FK 约束在
   * `../../../migrations/1783100000000-create-approval-records.ts` 内以
   * `ADD CONSTRAINT` 追加到既有 `tasks` 表（与该迁移创建 `AvailabilityOverride
   * .sourceTaskId` 外键的做法完全对称，仅这次是"晚到的实体反过来给早到的表
   * 补外键"）。`subjectId`（`ApprovalRecord` 自身字段）刻意保持弱引用不建
   * FK（多态目标表），与本处"单一确定目标"的强引用是两个不同场景，互不
   * 影响，见 `../../approval/entities/approval-record.entity.ts` 头部注释。
   */
  @Column({ type: "uuid", nullable: true })
  currentReworkSourceApprovalId!: string | null;

  @ManyToOne(() => ApprovalRecord, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "currentReworkSourceApprovalId" })
  currentReworkSourceApproval!: ApprovalRecord | null;

  /** 返工时由审核人指定是否顺延截止时间（PRD §4.2.7），默认 `false`。 */
  @Column({ type: "boolean", default: false })
  deadlineExtendedOnRework!: boolean;

  /** `sourceChannel='staff_self_created'` 时为 `true`（业务层校验职责）。 */
  @Column({ type: "boolean", default: false })
  requiresApprovalToPublish!: boolean;

  @Column({ type: "timestamptz", nullable: true })
  retentionArchivedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
