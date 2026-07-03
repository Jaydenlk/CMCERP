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

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
