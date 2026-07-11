// `AnnouncementRecipient`（受众快照 outbox）实体 — docs/17 §4 ANN-1 领域模型逐字。
//
// outbox 模式：本卡只负责"发布事务内写入 PENDING 行"，**不**发送任何通知、
// **不** enqueue 任何队列（卡文"明确禁止"第1条），实际投递由 ANN-2
// （docs/17 总卡表）用 worker 扫描本表实现。
//
// FK：`publicationId` → CASCADE（发布记录删除时受众快照一并清理，因为脱离
// 所属发布快照后本行本身不再有独立存在意义——不同于
// `Revision`/`Publication`→`Announcement`/`Revision` 的 RESTRICT，后者是"上游
// 不可删"，这里是"下游随上游走"，卡文 FK 表逐字区分两种删除语义）；
// `memberId` → RESTRICT（禁止级联删除成员，Member FK 全 RESTRICT，卡文逐字）。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  ManyToOne,
  JoinColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { AnnouncementPublication } from "./announcement-publication.entity";
import { Member } from "../../org/entities/member.entity";

export type AnnouncementRecipientStatus = "PENDING" | "DISPATCHED" | "FAILED";

@Entity("announcement_recipients")
@Index("idx_announcement_recipients_publication_member", ["publicationId", "memberId"], {
  unique: true,
})
@Index("idx_announcement_recipients_status", ["status"])
export class AnnouncementRecipient {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  publicationId!: string;

  @ManyToOne(() => AnnouncementPublication, { onDelete: "CASCADE" })
  @JoinColumn({ name: "publicationId" })
  publication!: AnnouncementPublication;

  @Column({ type: "uuid" })
  memberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  @Column({
    type: "enum",
    enum: ["PENDING", "DISPATCHED", "FAILED"],
    enumName: "announcement_recipient_status_enum",
    default: "PENDING",
  })
  status!: AnnouncementRecipientStatus;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
