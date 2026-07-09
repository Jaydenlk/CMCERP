// `Delegation`（委托会话）实体 — 《数据模型》未收录本实体（T48 于既有文档
// 定稿后新增域），权威来源为
// `E:\Agent program\CMC_ERP\docs\09-T48-代理式多方沟通-设计.md` §3.1（字段表）
// + §3.2（2026-07-10 订正版状态机，见 `delegation-state-machine.ts` 头部
// 注释）。字段/索引/FK 手法严格比照同域既有实体
// `../entities/conversation-session.entity.ts` / `../entities/bot-action-log.entity.ts`
// 的写法（`@Entity`+`@Index`+`ManyToOne`+`enumName` 显式命名）。
//
// [能力缺口]：本实体不参与飞书多维表格 1:1 对齐（PRD §2.4 要求仅适用于
// PRD 第4章原生模块，T48 是设计定稿后新增的 bot 代理式沟通域，`collectedContext`
// 与《数据模型》既有 `JSON-DEGRADE` 字段同样处理——jsonb 落库，不同步飞书）。
//
// 关键设计决定（侦察阶段自行判断，非文档显式写明，供后续 T48b/审计核对）：
//   1. `targetMemberId`/`targetSessionId` 均为 nullable（docs/09 §3.1 原文
//      "(nullable)"）：`initiated` 阶段目标可能尚未解析成功即转入
//      `target_unreachable`，此时两字段允许为空。
//   2. `intentCategory` 复用 `ConversationSession` 的
//      `ConversationIntentCategory` 类型会引入 `meeting_scheduling`/
//      `general_relay` 等 docs/09 §3.1 示例值但 `ConversationIntentCategory`
//      闭集中不存在这两个值——本文件按 docs/09 §3.1"复用/扩
//      conversation_intent"字面意思，独立定义 `DelegationIntentCategory`
//      闭集（不 import `ConversationIntentCategory`，避免把委托域的取值集合
//      污染回既有 `conversation_sessions.intentCategory` 枚举，也避免两个
//      语义不同的意图分类共享同一 TS 类型——同 trap-5/trap-7 既有先例）。
//   3. `outcomeActionLogId` 指向 `BotActionLog`，FK `onDelete: 'SET NULL'`
//      （委托记录本身比单次落地动作日志更长期，`BotActionLog` 若因故被清理
//      不应级联删除 `Delegation` 主记录；同 `NotificationRecord
//      .fallbackFromRecordId` 自引用可空外键的谨慎处理精神）。
//   4. `initiatorSessionId`/`targetSessionId` 均 FK → `conversation_sessions`，
//      `onDelete: 'CASCADE'`（会话删除则委托记录随之清理，与
//      `bot_action_logs.sessionId` 既有 CASCADE 手法一致）。
//   5. `initiatorMemberId` FK → `members`，`onDelete: 'CASCADE'`（同
//      `conversation_sessions.memberId` 既有手法）；`targetMemberId` 同样
//      CASCADE（成员离队清理时委托记录一并处理，隐私条款 docs/09 §3.1
//      "离队匿名化"落点见 T48b/privacy 域后续对接，本卡仅建地基）。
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
import { Member } from "../../../org/entities/member.entity";
import { ConversationSession } from "../../entities/conversation-session.entity";
import { BotActionLog } from "../../entities/bot-action-log.entity";

/**
 * docs/09 §3.1："复用/扩 conversation_intent（meeting_scheduling /
 * general_relay / …）"——独立闭集，不与 `ConversationIntentCategory` 共享
 * TS 类型（见文件头关键决定 2）。v1 范围（docs/09 §6）主例=约会议，故收录
 * `meeting_scheduling`；`general_relay` 为文档显式点名的兜底分类；
 * `other` 补齐兜底，呼应 `ConversationIntentCategory` 既有 `other` 惯例。
 */
export type DelegationIntentCategory =
  | "meeting_scheduling"
  | "general_relay"
  | "other";

export const DELEGATION_INTENT_CATEGORIES: readonly DelegationIntentCategory[] = [
  "meeting_scheduling",
  "general_relay",
  "other",
];

/**
 * `Delegation.status` 状态机取值集合 — docs/09 §3.2（2026-07-10 订正版）。
 * 合法弧定义见 `delegation-state-machine.ts`，本文件仅收录闭集，不重复
 * 状态图（单一事实源在状态机文件）。
 */
export type DelegationStatus =
  | "initiated"
  | "contacting_target"
  | "target_responded"
  | "awaiting_initiator_confirm"
  | "executing"
  | "completed"
  | "target_unreachable"
  | "timed_out"
  | "cancelled";

export const DELEGATION_STATUSES: readonly DelegationStatus[] = [
  "initiated",
  "contacting_target",
  "target_responded",
  "awaiting_initiator_confirm",
  "executing",
  "completed",
  "target_unreachable",
  "timed_out",
  "cancelled",
];

@Entity("delegations")
@Index("idx_delegations_initiator_member", ["initiatorMemberId"])
@Index("idx_delegations_target_member", ["targetMemberId"])
@Index("idx_delegations_status", ["status"])
@Index("idx_delegations_timeout_at", ["timeoutAt"])
export class Delegation {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  initiatorMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "CASCADE" })
  @JoinColumn({ name: "initiatorMemberId" })
  initiatorMember!: Member;

  /** 目标 A（未解析/未绑定时空），docs/09 §3.1。 */
  @Column({ type: "uuid", nullable: true })
  targetMemberId!: string | null;

  @ManyToOne(() => Member, { onDelete: "CASCADE", nullable: true })
  @JoinColumn({ name: "targetMemberId" })
  targetMember!: Member | null;

  /** 事由原文（如"约周会时间"），docs/09 §3.1。 */
  @Column({ type: "text" })
  purposeText!: string;

  @Column({
    type: "enum",
    enum: DELEGATION_INTENT_CATEGORIES,
    enumName: "delegation_intent_category_enum",
  })
  intentCategory!: DelegationIntentCategory;

  @Column({
    type: "enum",
    enum: DELEGATION_STATUSES,
    enumName: "delegation_status_enum",
    default: "initiated",
  })
  status!: DelegationStatus;

  /** 发起人会话，docs/09 §3.1。 */
  @Column({ type: "uuid" })
  initiatorSessionId!: string;

  @ManyToOne(() => ConversationSession, { onDelete: "CASCADE" })
  @JoinColumn({ name: "initiatorSessionId" })
  initiatorSession!: ConversationSession;

  /** A 的委托会话（未外呼成功前为空），docs/09 §3.1。 */
  @Column({ type: "uuid", nullable: true })
  targetSessionId!: string | null;

  @ManyToOne(() => ConversationSession, { onDelete: "CASCADE", nullable: true })
  @JoinColumn({ name: "targetSessionId" })
  targetSession!: ConversationSession | null;

  /**
   * A 多轮回应的结构化归纳（GLM 解析结果），docs/09 §3.1。`[能力缺口]`：
   * jsonb 无飞书对应字段，同《数据模型》§0 `JSON-DEGRADE` 既有约定处理
   * 口径（本实体本身不参与飞书同步，见文件头注释）。
   */
  @Column({ type: "jsonb", nullable: true })
  collectedContext!: Record<string, unknown> | null;

  /** 落地动作留痕，docs/09 §3.1；`SET NULL`理由见文件头关键决定 3。 */
  @Column({ type: "uuid", nullable: true })
  outcomeActionLogId!: string | null;

  @ManyToOne(() => BotActionLog, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "outcomeActionLogId" })
  outcomeActionLog!: BotActionLog | null;

  /** 超时时刻（createdAt + DELEGATION_TIMEOUT_HOURS，默认 1h），docs/09 §3.1/D3。 */
  @Column({ type: "timestamptz" })
  timeoutAt!: Date;

  /** 已提醒 A 时刻（防重复提醒），docs/09 §3.1。 */
  @Column({ type: "timestamptz", nullable: true })
  remindedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
