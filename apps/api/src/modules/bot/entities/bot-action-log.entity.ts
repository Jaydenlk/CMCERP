// `BotActionLog`（Bot 动作日志，风险分级与回滚）实体 — 《数据模型》§10.3，
// 落地《架构》§3.1 不变量："每个可执行动作必须声明 riskLevel: 'low'|'high'；
// high 级别必须实现 rollback() 且执行前必须走确认卡片二次交互"。
//
// trap-7 提示（《任务卡》§0.3，逐字对齐）：本文件 `riskLevel`（仅 low/high）
// 与 `Task.priority`（urgent/high/medium/low，任务优先级）都含取值 `high`
// 但语义完全不同，两个字段来源实体不同——本文件不 import、不复用
// `Task.priority` 的类型定义，`BotActionRiskLevel` 是完全独立的类型。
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
import { ConversationSession } from "./conversation-session.entity";

/** trap-7：与 `Task.priority` 同值不同义，禁止共享类型定义，见文件头注释。 */
export type BotActionRiskLevel = "low" | "high";

export const BOT_ACTION_RISK_LEVELS: readonly BotActionRiskLevel[] = ["low", "high"];

export type BotActionLogStatus =
  | "pending_confirmation"
  | "executed"
  | "rejected"
  | "rolled_back";

export const BOT_ACTION_LOG_STATUSES: readonly BotActionLogStatus[] = [
  "pending_confirmation",
  "executed",
  "rejected",
  "rolled_back",
];

@Entity("bot_action_logs")
@Index("idx_bot_action_logs_risk_status", ["riskLevel", "status"])
export class BotActionLog {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  sessionId!: string;

  @ManyToOne(() => ConversationSession, { onDelete: "CASCADE" })
  @JoinColumn({ name: "sessionId" })
  session!: ConversationSession;

  /** 如 create_task/publish_document/delete_document/batch_dispatch（工具名）。 */
  @Column({ type: "varchar", length: 100 })
  actionType!: string;

  @Column({
    type: "enum",
    enum: BOT_ACTION_RISK_LEVELS,
    enumName: "bot_action_risk_level_enum",
  })
  riskLevel!: BotActionRiskLevel;

  /** 如 Task/KnowledgeItem，目标实体的类型名。 */
  @Column({ type: "varchar", length: 100 })
  targetEntityType!: string;

  @Column({ type: "varchar", length: 100 })
  targetEntityId!: string;

  /** `riskLevel='high'` 时恒为 true（应用层守卫强制，见 action-registry.ts）。 */
  @Column({ type: "boolean" })
  requiresConfirmation!: boolean;

  /** `requiresConfirmation=true` 时，执行前必填。 */
  @Column({ type: "timestamptz", nullable: true })
  confirmedAt!: Date | null;

  @Column({
    type: "enum",
    enum: BOT_ACTION_LOG_STATUSES,
    enumName: "bot_action_log_status_enum",
    default: "pending_confirmation",
  })
  status!: BotActionLogStatus;

  /** `riskLevel='high'` 时恒为 true。 */
  @Column({ type: "boolean" })
  rollbackAvailable!: boolean;

  /** `status='rolled_back'` 时必填。 */
  @Column({ type: "timestamptz", nullable: true })
  rollbackExecutedAt!: Date | null;

  /** 确认卡展示后等待执行的原始结构化参数；点击确认时从日志恢复，禁止靠内存续存。 */
  @Column({ type: "jsonb", nullable: true })
  confirmationPayload!: Record<string, unknown> | null;

  /** 高风险确认绑定的规范化动作参数指纹；旧动作与无需载荷绑定的动作可为空。 */
  @Column({ type: "varchar", length: 64, nullable: true })
  confirmationPayloadFingerprint!: string | null;

  /** 一次性确认事实被业务命令原子消费的时间；为空表示尚未消费。 */
  @Column({ type: "timestamptz", nullable: true })
  consumedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
