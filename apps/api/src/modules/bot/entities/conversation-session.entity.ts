// `ConversationSession`（对话会话）实体 — 《数据模型》§10.1。
//
// trap-5 提示（《任务卡》§0.3）：`imChannel` 在此额外含 `web`（网页对话窗，
// T33），比 `ImAccountBinding.imChannel`（仅 feishu/dingtalk/wecom）多一值，
// 本文件独立定义 `ConversationImChannel`，不与 `ImAccountBinding`/
// `NotificationRule` 两处既有渠道枚举共享 TS 类型（同 trap-5 既有先例）。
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

export type ConversationImChannel = "feishu" | "dingtalk" | "wecom" | "web";

/** PRD §4.8 核心能力 1-8 对应的意图分类闭集，逐字对齐《数据模型》§10.1。 */
export type ConversationIntentCategory =
  | "task_lifecycle"
  | "timetable_ocr"
  | "handoff"
  | "query"
  | "document_generation"
  | "equipment_operation"
  | "onboarding"
  | "other";

export const CONVERSATION_INTENT_CATEGORIES: readonly ConversationIntentCategory[] = [
  "task_lifecycle",
  "timetable_ocr",
  "handoff",
  "query",
  "document_generation",
  "equipment_operation",
  "onboarding",
  "other",
];

@Entity("conversation_sessions")
@Index("idx_conversation_sessions_member_created", ["memberId", "createdAt"])
@Index("idx_conversation_sessions_intent_category", ["intentCategory"])
export class ConversationSession {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  memberId!: string;

  @ManyToOne(() => Member, { onDelete: "CASCADE" })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  @Column({
    type: "enum",
    enum: ["feishu", "dingtalk", "wecom", "web"],
    enumName: "conversation_im_channel_enum",
  })
  imChannel!: ConversationImChannel;

  @Column({
    type: "enum",
    enum: CONVERSATION_INTENT_CATEGORIES,
    enumName: "conversation_intent_category_enum",
  })
  intentCategory!: ConversationIntentCategory;

  /** 每次追问自增，PRD §8 验收基线"Bot 立项对话轮数不超过 5 轮"判据来源。 */
  @Column({ type: "int", default: 0 })
  roundCount!: number;

  @Column({ type: "timestamptz", nullable: true })
  resolvedAt!: Date | null;

  /** 超 5 轮未收口且转人工网页补全时置 true（PRD §8）。 */
  @Column({ type: "boolean", default: false })
  escalatedToWebForm!: boolean;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
