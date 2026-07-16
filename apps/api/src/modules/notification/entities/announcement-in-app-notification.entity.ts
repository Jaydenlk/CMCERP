// `AnnouncementInAppNotification`（站内公告通知落库）实体 — docs/17d §6.3 逐字。
//
// 与 `AnnouncementDeliveryAttempt(channel='IN_APP')` 一对一（同一
// `deliveryKey` 语义，`announcementRecipientId` 唯一索引）。写入契约：
// INSERT（`ON CONFLICT ("announcementRecipientId") DO NOTHING`）与对应
// Attempt 的 `settleSent()` 应在同一数据库事务内原子提交（D12 修正），见
// `announcement-delivery.store.ts` 的 `settleSentInApp()`。
//
// `memberId` 必须与同一次读取的 `announcementRecipient.memberId` 同源赋值，
// 不接受独立传参（D4 评审提醒，防止双重事实源风险）。
//
// `title`/`bodyMarkdown` 是发布时刻从当时 published revision 冻结拷贝的
// 快照，不追随后续修订（语义对齐 ANN-1 Publication 快照不可变精神）；不设
// 时间过期（D15 修正：站内是长期可查看读模型，非时效性推送）。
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
import { AnnouncementRecipient } from "../../announcement/entities/announcement-recipient.entity";
import { Member } from "../../org/entities/member.entity";

@Entity("announcement_in_app_notifications")
@Index("idx_announcement_in_app_notifications_recipient", [
  "announcementRecipientId",
], { unique: true })
export class AnnouncementInAppNotification {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  announcementRecipientId!: string;

  @ManyToOne(() => AnnouncementRecipient, { onDelete: "CASCADE" })
  @JoinColumn({ name: "announcementRecipientId" })
  announcementRecipient!: AnnouncementRecipient;

  /** 必须与同一次读取的 recipient.memberId 同源赋值（D4 评审提醒）。 */
  @Column({ type: "uuid" })
  memberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  /** 发布时刻从当时 published revision 冻结拷贝，不追随后续修订。 */
  @Column({ type: "varchar", length: 120 })
  title!: string;

  @Column({ type: "varchar", length: 5000 })
  bodyMarkdown!: string;

  @Column({ type: "timestamptz", nullable: true })
  readAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
