// `NotificationRecord`（通知发送记录）实体 — 《数据模型》§11.2。
//
// trap-1 提示（《任务卡》§0.3）：`status` 字段同名出现在十余个实体上但各自
// 状态机独立；本实体状态机守卫见 `../notification-record-status.state-machine.ts`，
// 禁止复用/抽成跨实体通用 `setStatus()`。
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
import { NOTIFICATION_CHANNEL_NAMES, NotificationRule } from "./notification-rule.entity";
import type { NotificationChannelName } from "./notification-rule.entity";

/** 《数据模型》§11.2.1 状态机取值集合，逐字对齐，禁止改写命名。 */
export type NotificationRecordStatus =
  | "pending"
  | "sent"
  | "delivered"
  | "failed"
  | "escalated_to_email";

export const NOTIFICATION_RECORD_STATUSES: readonly NotificationRecordStatus[] = [
  "pending",
  "sent",
  "delivered",
  "failed",
  "escalated_to_email",
];

@Entity("notification_records")
@Index("idx_notification_records_recipient_created", [
  "recipientMemberId",
  "createdAt",
])
@Index("idx_notification_records_channel_status", ["channel", "status"])
@Index("uq_notification_records_deduplication_key", ["deduplicationKey"], { unique: true, where: '"deduplicationKey" IS NOT NULL' })
export class NotificationRecord {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  ruleId!: string;

  @ManyToOne(() => NotificationRule, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "ruleId" })
  rule!: NotificationRule;

  @Column({ type: "uuid" })
  recipientMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "recipientMemberId" })
  recipientMember!: Member;

  @Column({
    type: "enum",
    enum: NOTIFICATION_CHANNEL_NAMES,
    enumName: "notification_channel_name_enum",
  })
  channel!: NotificationChannelName;

  @Column({ type: "text" })
  content!: string;

  @Column({
    type: "enum",
    enum: NOTIFICATION_RECORD_STATUSES,
    enumName: "notification_record_status_enum",
    default: "pending",
  })
  status!: NotificationRecordStatus;

  /** `status='failed'` 时必填（业务层校验职责，见 `notification.service.ts`）。 */
  @Column({ type: "varchar", length: 500, nullable: true })
  failureReason!: string | null;

  /**
   * `channel='email'` 且发信成功时，写入 Resend 返回的邮件 id（`emails.send()`
   * 响应 `data.id`，见 `channels/email/email.channel.ts` `send()` 返回的
   * `NotificationChannelSendResult.messageId`）。《数据模型》§11.2 未登记本
   * 字段（本任务 T35 新增，字段本身文档置信度依据：《接口设计》§5.4"驱动
   * 对应 `NotificationRecord.status` 从 `sent` 更新为 `delivered`/`failed`"
   * 这一判据本身要求存在某种方式把 Resend Webhook 回执关联回具体记录，而
   * §11.2 建表字段清单未列出任何可用的关联键；本字段是该判据的最小实现
   * 落点，供 `POST /webhooks/resend/events` 按 `data.email_id` 反查
   * 目标记录，不复用/不影响既有任何字段语义）。
   */
  @Column({ type: "varchar", length: 255, nullable: true })
  providerMessageId!: string | null;

  /**
   * `channel='email'` 且由短信降级产生时必填（PRD §4.9/§4.12 短信失败自动
   * 降级为邮件）；不变量校验见
   * `../notification-record-status.state-machine.ts` 的
   * `assertNotificationRecordFallbackInvariant()`。
   */
  @Column({ type: "uuid", nullable: true })
  fallbackFromRecordId!: string | null;

  @ManyToOne(() => NotificationRecord, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "fallbackFromRecordId" })
  fallbackFromRecord!: NotificationRecord | null;

  @Column({ type: "varchar", length: 255, nullable: true })
  deduplicationKey!: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
