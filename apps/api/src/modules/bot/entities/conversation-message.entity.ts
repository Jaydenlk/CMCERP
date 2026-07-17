// `ConversationMessage`（对话消息记录）实体 — 《数据模型》§10.2。
//
// 判据（《数据模型》§10.2，对齐 PRD §4.14）：本表查询接口默认仅本人可见；
// 部长/主席/管理员仅在"纠纷排查或审计"场景下可查询，该场景访问必须同时写入
// 一条 `AuditLog`——本实体文件本身只落字段，可见性 Interceptor 的接线属于
// 后续对话查询接口任务范围（T28 只建地基，不在本卡实现查询 API）。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from "typeorm";
import { ConversationSession } from "./conversation-session.entity";

export type ConversationMessageSender = "user" | "bot";

/**
 * `forwarded_message`（安全修复复用，B→A 跨用户委托注入，2026-07-18，见
 * `DELIVERY-G50-B2A.md`）：此前该枚举值只声明未被任何代码写入过，本次修复
 * 复用它标记"非本会话参与者自己当场所述、由系统转发的外部内容"（唯一写入
 * 点：`delegation-orchestrator.service.ts.handleTargetResponse()`，把委托
 * 目标 B 的回复转述进发起人 A 的 direct 会话）。`bot/orchestrator/
 * orchestrator.service.ts.loadRecentHistory()` 据此把这类消息整条排除，
 * 不送入 GLM 上下文——不新增 DB 枚举值/不需要新迁移（`1783180000000
 * -create-bot-tables.ts` 建表 SQL 早已包含 `'forwarded_message'`）。
 */
export type ConversationMessageContentType =
  | "text"
  | "image"
  | "voice"
  | "file"
  | "forwarded_message";

export const CONVERSATION_MESSAGE_CONTENT_TYPES: readonly ConversationMessageContentType[] = [
  "text",
  "image",
  "voice",
  "file",
  "forwarded_message",
];

@Entity("conversation_messages")
@Index("idx_conversation_messages_session_created", ["sessionId", "createdAt"])
export class ConversationMessage {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  sessionId!: string;

  @ManyToOne(() => ConversationSession, { onDelete: "CASCADE" })
  @JoinColumn({ name: "sessionId" })
  session!: ConversationSession;

  @Column({
    type: "enum",
    enum: ["user", "bot"],
    enumName: "conversation_message_sender_enum",
  })
  sender!: ConversationMessageSender;

  @Column({
    type: "enum",
    enum: CONVERSATION_MESSAGE_CONTENT_TYPES,
    enumName: "conversation_message_content_type_enum",
  })
  contentType!: ConversationMessageContentType;

  /** `contentType='text'` 时必填，应用层校验，本文件只保留可空列。 */
  @Column({ type: "text", nullable: true })
  rawText!: string | null;

  /** `contentType` 属于 image/voice/file 时必填；附件引用（URL/文件 ID）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  attachmentRef!: string | null;

  /** 离队清理写入，见《数据模型》§18。 */
  @Column({ type: "timestamptz", nullable: true })
  anonymizedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;
}
