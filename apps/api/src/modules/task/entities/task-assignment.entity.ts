// `TaskAssignment`（派发与邀请，统一承载三种派发方式）实体 — 《数据模型》§4.3
// （PRD §4.2.4）。
//
// trap-2 提示（《任务卡》§0.3）：`confirmStatus` 同名也出现在
// `TimetableSubmission.confirmStatus`（课表确认，`../../org/timetable/`），
// 两套枚举值与迁移规则完全不同，本实体导出的 `TaskAssignmentConfirmStatus`
// 仅供 `TaskAssignment` 使用，禁止与课表确认状态机合并或共享同一 TS 类型/Guard。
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
import { Task } from "./task.entity";

/**
 * 派发方式 — PRD §4.2.4"一句话说清关系"：`square_claim` 即"任务广场"（抢单模式）
 * 的内部编码；`assign_confirm` 覆盖"指派+确认"与"定向邀请"两种口径。
 */
export type TaskAssignmentMethod =
  | "direct_assign"
  | "square_claim"
  | "assign_confirm";

export type TaskAssignmentRole = "photography" | "videography" | "both";

/**
 * `TaskAssignment.confirmStatus` 取值集合，仅描述"某一次派发/邀请记录"的
 * 确认状态，不驱动 `Task.status`（两者是独立层，参照 trap-4 同类原则：一次
 * 邀请确认结果不直接等同于任务整体状态迁移，需经 `../task-state-machine.ts`
 * 显式 `transition()` 调用才反映到 `Task.status`）。
 */
export type TaskAssignmentConfirmStatus =
  | "awaiting_confirmation"
  | "confirmed"
  | "declined"
  | "timed_out_reassigned";

@Entity("task_assignments")
@Index("idx_task_assignments_task_confirm", ["taskId", "confirmStatus"])
@Index("idx_task_assignments_confirm_deadline", ["confirmDeadline"])
export class TaskAssignment {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  taskId!: string;

  @ManyToOne(() => Task, { onDelete: "CASCADE" })
  @JoinColumn({ name: "taskId" })
  task!: Task;

  @Column({
    type: "enum",
    enum: ["direct_assign", "square_claim", "assign_confirm"],
    enumName: "task_assignment_method_enum",
  })
  method!: TaskAssignmentMethod;

  /** `method='direct_assign'`/`assign_confirm` 时必填（业务层校验职责）。 */
  @Column({ type: "uuid", nullable: true })
  assignedByMemberId!: string | null;

  @ManyToOne(() => Member, { onDelete: "RESTRICT", nullable: true })
  @JoinColumn({ name: "assignedByMemberId" })
  assignedByMember!: Member | null;

  /** `method='assign_confirm'` 时必填（业务层校验职责）。 */
  @Column({ type: "uuid", nullable: true })
  inviteeMemberId!: string | null;

  @ManyToOne(() => Member, { onDelete: "RESTRICT", nullable: true })
  @JoinColumn({ name: "inviteeMemberId" })
  inviteeMember!: Member | null;

  /** `method='square_claim'` 时必填（抢单人，业务层校验职责）。 */
  @Column({ type: "uuid", nullable: true })
  claimedByMemberId!: string | null;

  @ManyToOne(() => Member, { onDelete: "RESTRICT", nullable: true })
  @JoinColumn({ name: "claimedByMemberId" })
  claimedByMember!: Member | null;

  @Column({
    type: "enum",
    enum: ["photography", "videography", "both"],
    enumName: "task_assignment_role_enum",
  })
  role!: TaskAssignmentRole;

  @Column({ type: "text", nullable: true })
  recommendationReason!: string | null;

  /**
   * 必填，默认值按 `method` 由服务层决定（三种派发方式初值不同，不设
   * 统一 DB 默认值，与 `Member.authProvider` 等纯字面量默认不同）。
   */
  @Column({
    type: "enum",
    enum: [
      "awaiting_confirmation",
      "confirmed",
      "declined",
      "timed_out_reassigned",
    ],
    enumName: "task_assignment_confirm_status_enum",
  })
  confirmStatus!: TaskAssignmentConfirmStatus;

  /** `confirmStatus='declined'` 时选填（PRD §4.2.5 合理拒绝需说明理由）。 */
  @Column({ type: "text", nullable: true })
  declineReason!: string | null;

  /**
   * 由部长/负责人判定，`true` 时不计入接单率负面统计（PRD §4.2.5/§4.6）。
   * 判定发生在拒绝之后，故列默认保持未判定（`null`），不设 `default: false`。
   */
  @Column({ type: "boolean", nullable: true })
  isReasonableDecline!: boolean | null;

  /** `method='assign_confirm'` 时必填，超时自动改派（业务层校验职责）。 */
  @Column({ type: "timestamptz", nullable: true })
  confirmDeadline!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
