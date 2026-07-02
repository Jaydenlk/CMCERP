// `TaskStateLog`（任务状态迁移日志）实体 — 《数据模型》§4.4，支撑 §4.2.1
// 状态机不变量与可追溯性（PRD §7"可追溯"）。
//
// 判据（《数据模型》§4.2.1 判据 2）：任何 `Task.status` 迁移必须在同一事务内
// 写入一条本实体记录；缺失日志的状态变更判定为违反《架构》§5 危险区不变量。
// 本实体自身不承担"同事务写入"的强制机制（那是调用方 Repository/Service 层
// 职责），但 `../task-state-machine.ts` 的 `transition()` 是唯一状态计算入口，
// 每次调用必定同时返回一条本实体所需的日志数据，结构上不给调用方"只改状态
// 不写日志"的捷径。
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
import type { TaskStatus } from "./task.entity";

export type TaskStateLogTriggerSource =
  | "manual_web"
  | "manual_bot"
  | "system_timeout"
  | "system_auto";

const TASK_STATUS_ENUM_VALUES: TaskStatus[] = [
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
];

@Entity("task_state_logs")
@Index("idx_task_state_logs_task_created", ["taskId", "createdAt"])
export class TaskStateLog {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  taskId!: string;

  @ManyToOne(() => Task, { onDelete: "CASCADE" })
  @JoinColumn({ name: "taskId" })
  task!: Task;

  /** 首次创建时可为空（任务刚建立尚无"迁移前状态"）。 */
  @Column({
    type: "enum",
    enum: TASK_STATUS_ENUM_VALUES,
    enumName: "task_status_enum",
    nullable: true,
  })
  fromStatus!: TaskStatus | null;

  @Column({
    type: "enum",
    enum: TASK_STATUS_ENUM_VALUES,
    enumName: "task_status_enum",
  })
  toStatus!: TaskStatus;

  /** 人工触发必填；系统自动触发（如超时）为空。 */
  @Column({ type: "uuid", nullable: true })
  triggeredByMemberId!: string | null;

  @ManyToOne(() => Member, { onDelete: "RESTRICT", nullable: true })
  @JoinColumn({ name: "triggeredByMemberId" })
  triggeredByMember!: Member | null;

  @Column({
    type: "enum",
    enum: ["manual_web", "manual_bot", "system_timeout", "system_auto"],
    enumName: "task_state_log_trigger_source_enum",
  })
  triggerSource!: TaskStateLogTriggerSource;

  /** 选填（如返工原因、拒绝原因）。 */
  @Column({ type: "text", nullable: true })
  reason!: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
