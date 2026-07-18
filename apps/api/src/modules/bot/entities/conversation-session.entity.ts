// `ConversationSession`（对话会话）实体 — 《数据模型》§10.1。
//
// trap-5 提示（《任务卡》§0.3）：`imChannel` 在此额外含 `web`（网页对话窗，
// T33），比 `ImAccountBinding.imChannel`（仅 feishu/dingtalk/wecom）多一值，
// 本文件独立定义 `ConversationImChannel`，不与 `ImAccountBinding`/
// `NotificationRule` 两处既有渠道枚举共享 TS 类型（同 trap-5 既有先例）。
//
// W2（docs/26 §5 生活化只读接入大脑）追加 `"wechat_personal"`：微信个人号
// ClawBot 通道真正开始产生 `ConversationSession`（W1 阶段仅归一化事件+
// 绑定，不接 orchestrator，未曾需要本枚举含微信值——见
// `im-channel-adapter.interface.ts` `ImChannelName` 头部注释"W1 新增"一节）。
// trap-5 纪律延续：本次只扩本文件这一处枚举，`ImAccountBinding.imChannel`/
// `NotificationChannelName` 不跟随扩展（前者微信绑定走独立
// `MemberWechatBinding` 实体，非 `ImAccountBinding` 第四渠道值；后者机会型
// 通知能力已被 docs/26 末尾"产品定位转向"砍掉，无需扩）。迁移见
// `apps/api/src/migrations/1783460000000-add-conversation-im-channel-wechat-personal.ts`。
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

export type ConversationImChannel = "feishu" | "dingtalk" | "wecom" | "web" | "wechat_personal";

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

/**
 * 会话来源标记（安全修复，2026-07-17，跨用户委托注入漏洞，见
 * `DELIVERY-SEC-INJECT.md`）。docs/09 §3.4 原文早已要求"建 A 的
 * targetSession（**标记为 delegation-target**）"，但实现代码此前从未真正
 * 落地这个标记——`delegation-orchestrator.service.ts
 * .getOrCreateSessionForMember()` 建的委托会话与 B 自己的常规对话会话，
 * 在 `OrchestratorService.getOrCreateSession()` 眼里完全不可区分：两者都是
 * `resolvedAt IS NULL` 的"未收口"会话（`resolvedAt` 全仓从未被任何代码
 * 写过，见下方该字段注释），委托会话建得更晚时会被当作"B 当前打开的会话"
 * 复用，A 在委托流程里写入的文本因此会作为 B 的 bot"历史发言"污染 B 之后
 * 每一轮对 GLM 的请求（真实跨用户提示词注入，安全核查线确认）。
 *
 * 本字段是隔离的唯一权威依据：`getOrCreateSession()` 只在
 * `originatedFrom==='direct'` 的会话里挑选/复用/新建，不依赖也不需要
 * `resolvedAt` 被正确维护——即使 `resolvedAt` 永远是 NULL（现状），隔离
 * 依然成立。
 */
export type ConversationSessionOrigin = "direct" | "delegation";

export const CONVERSATION_SESSION_ORIGINS: readonly ConversationSessionOrigin[] = [
  "direct",
  "delegation",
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
    enum: ["feishu", "dingtalk", "wecom", "web", "wechat_personal"],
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

  /**
   * 声明至今（T28 起）从未被任何应用代码写入过（只有本文件声明、建表
   * SQL、`orchestrator.service.ts.getOrCreateSession()` 的 `IsNull()`
   * **读取**、一份测试 fixture——全仓无写入点，2026-07-17 安全核查确认）。
   * "常规会话何时算已收口"目前没有任何业务触发点（未建能力，非本次安全
   * 修复范围，见交付报告缺口登记），本字段暂仍是死列，语义保持"预留、
   * 尚未启用"，不在本次修复中赋予新含义——跨用户会话隔离已改由上方
   * `originatedFrom` 独立承担，不依赖本字段被写入。
   */
  @Column({ type: "timestamptz", nullable: true })
  resolvedAt!: Date | null;

  /** 见上方 `ConversationSessionOrigin` 类型注释——安全隔离的权威字段。 */
  @Column({
    type: "enum",
    enum: CONVERSATION_SESSION_ORIGINS,
    enumName: "conversation_session_origin_enum",
    default: "direct",
  })
  originatedFrom!: ConversationSessionOrigin;

  /** 超 5 轮未收口且转人工网页补全时置 true（PRD §8）。 */
  @Column({ type: "boolean", default: false })
  escalatedToWebForm!: boolean;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
