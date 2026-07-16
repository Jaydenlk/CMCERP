// `AnnouncementDeliveryAttempt`（公告投递细分记录）实体 — docs/17d §6.2 逐字。
//
// trap-1 提示（《任务卡》§0.3）：`status` 字段同名出现在十余个实体上但各自
// 状态机独立；本实体状态机取值集合按 `channel` 分渠道限定子集（见下方
// `FEISHU_STATUSES`/`IN_APP_STATUSES`），不得与 `NotificationRecord.status`/
// `AnnouncementRecipient.status` 混用。
//
// trap-5 提示：`channel` 是第三套独立枚举 `announcement_delivery_channel_enum`
// （仅 `FEISHU|IN_APP` 两值，D13 拍板不含 WECHAT），与
// `ImAccountBinding.imChannel`（`feishu|dingtalk|wecom`）/
// `NotificationRecord.channel`（另含 `sms`/`email`/`in_app`）取值集合均不同，
// 禁止共享同一 TS 类型定义或数据库枚举类型。
//
// D6 唯一权威回写规则（父 `AnnouncementRecipient.status` 汇总，见
// `announcement-delivery.store.ts` 的 `recalculateRecipientStatus()`）：
// 两渠道 Attempt 均终态（SENT/FAILED_PERMANENT）时才回写，至少一路 SENT
// 则 DISPATCHED，零路 SENT 则 FAILED，否则维持 PENDING。
//
// D10 明确声明：本表 claim-lease 机制是 at-least-once 语义，`sendMessage()`
// 成功但 `settleSent()` 前进程崩溃这一窗口无法被 `providerIdempotencyKey`
// 消除，只能靠 `claimedBy`+`leaseUntil` 条件更新防止过期 worker 覆盖状态；
// 不得在本文件任何注释或代码中声称"已消除重复发送风险"。
import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { AnnouncementRecipient } from "../../announcement/entities/announcement-recipient.entity";

/** D13 拍板：仅两值，不含 WECHAT——本卡与微信零挂载，连枚举值都不预留。 */
export type AnnouncementDeliveryChannel = "FEISHU" | "IN_APP";

export const ANNOUNCEMENT_DELIVERY_CHANNELS: readonly AnnouncementDeliveryChannel[] =
  ["FEISHU", "IN_APP"];

/** D8+D14-C+D15 综合终值：FEISHU 含 `WAITING_BINDING`，IN_APP 不含。 */
export type AnnouncementDeliveryStatus =
  | "PENDING"
  | "PROCESSING"
  | "WAITING_BINDING"
  | "SENT"
  | "FAILED_RETRYABLE"
  | "FAILED_PERMANENT";

export const FEISHU_DELIVERY_STATUSES: readonly AnnouncementDeliveryStatus[] = [
  "PENDING",
  "PROCESSING",
  "WAITING_BINDING",
  "SENT",
  "FAILED_RETRYABLE",
  "FAILED_PERMANENT",
];

export const IN_APP_DELIVERY_STATUSES: readonly AnnouncementDeliveryStatus[] = [
  "PENDING",
  "PROCESSING",
  "SENT",
  "FAILED_PERMANENT",
];

/** D14-C 终态失败原因码，与其他失败原因码字符串区分（72 小时窗口到期仍未绑定）。 */
export const MISSING_FEISHU_BINDING_EXPIRED = "MISSING_FEISHU_BINDING_EXPIRED";

/** 各渠道 `attemptCount` 上限（D8 修正：FEISHU 沿用参照实现的 4 次，IN_APP 新拍板 3 次）。 */
export const FEISHU_MAX_ATTEMPT_COUNT = 4;
export const IN_APP_MAX_ATTEMPT_COUNT = 3;

@Entity("announcement_delivery_attempts")
@Index("idx_announcement_delivery_attempts_recipient_channel", [
  "announcementRecipientId",
  "channel",
], { unique: true })
@Index("idx_announcement_delivery_attempts_delivery_key", ["deliveryKey"], {
  unique: true,
})
@Index(
  "idx_announcement_delivery_attempts_provider_idempotency_key",
  ["providerIdempotencyKey"],
  { unique: true, where: `"channel" = 'FEISHU' AND "providerIdempotencyKey" IS NOT NULL` },
)
@Index(
  "idx_announcement_delivery_attempts_recovery",
  ["channel", "status", "leaseUntil", "nextAttemptAt"],
  { where: `"status" IN ('PENDING', 'PROCESSING', 'WAITING_BINDING')` },
)
@Check(
  "chk_announcement_delivery_attempts_expiry_by_channel",
  `(("channel" = 'IN_APP' AND "expiresAt" IS NULL) OR ("channel" = 'FEISHU' AND "expiresAt" IS NOT NULL))`,
)
@Check(
  "chk_announcement_delivery_attempts_waiting_binding_feishu_only",
  `("channel" = 'FEISHU' OR "status" <> 'WAITING_BINDING')`,
)
@Check(
  "chk_announcement_delivery_attempts_attempt_count_range",
  `(("channel" = 'FEISHU' AND "attemptCount" BETWEEN 0 AND 4) OR ("channel" = 'IN_APP' AND "attemptCount" BETWEEN 0 AND 3))`,
)
@Check(
  "chk_announcement_delivery_attempts_claim_fields",
  `(("status" = 'PROCESSING' AND "claimedBy" IS NOT NULL AND "leaseUntil" IS NOT NULL) OR ("status" <> 'PROCESSING' AND "claimedBy" IS NULL AND "leaseUntil" IS NULL))`,
)
@Check(
  "chk_announcement_delivery_attempts_failure_reason_required",
  `("status" NOT IN ('FAILED_PERMANENT', 'FAILED_RETRYABLE') OR "failureReason" IS NOT NULL)`,
)
@Check(
  "chk_announcement_delivery_attempts_provider_idempotency_key_feishu_only",
  `("channel" = 'FEISHU' OR "providerIdempotencyKey" IS NULL)`,
)
export class AnnouncementDeliveryAttempt {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  announcementRecipientId!: string;

  @ManyToOne(() => AnnouncementRecipient, { onDelete: "CASCADE" })
  @JoinColumn({ name: "announcementRecipientId" })
  announcementRecipient!: AnnouncementRecipient;

  @Column({
    type: "enum",
    enum: ANNOUNCEMENT_DELIVERY_CHANNELS,
    enumName: "announcement_delivery_channel_enum",
  })
  channel!: AnnouncementDeliveryChannel;

  /** 按渠道限定取值子集（CHECK 约束在数据库层兜底，见上方装饰器）。 */
  @Column({ type: "varchar", length: 32 })
  status!: AnnouncementDeliveryStatus;

  /** 格式 `${publicationId}/${memberId}/${channel}`，见 `announcement-delivery.contracts.ts`。 */
  @Column({ type: "varchar", length: 255 })
  deliveryKey!: string;

  /** 仅 FEISHU 非空：`sha256(deliveryKey)` 的 base64url，固定 43 字符。 */
  @Column({ type: "varchar", length: 43, nullable: true })
  providerIdempotencyKey!: string | null;

  @Column({ type: "int", default: 0 })
  attemptCount!: number;

  /** `status` 为失败类终态时必填；WAITING_BINDING 超时固定值见 `MISSING_FEISHU_BINDING_EXPIRED`。 */
  @Column({ type: "varchar", length: 100, nullable: true })
  failureReason!: string | null;

  @Column({ type: "varchar", length: 255, nullable: true })
  providerMessageId!: string | null;

  /** claim 中（PROCESSING）时必填，见 CHECK `chk_announcement_delivery_attempts_claim_fields`。 */
  @Column({ type: "uuid", nullable: true })
  claimedBy!: string | null;

  @Column({ type: "timestamptz", nullable: true })
  leaseUntil!: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  nextAttemptAt!: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  firstAttemptAt!: Date | null;

  /**
   * 仅 FEISHU 渠道非空；创建时一次性固化为
   * `publication.publishedAt + ANN2_DELIVERY_EXPIRY_HOURS`（D15 修正，
   * 不随后续 env 变更漂移）。IN_APP 恒为 NULL（不因时间过期，D15 修正）。
   */
  @Column({ type: "timestamptz", nullable: true })
  expiresAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
