// `AnnouncementPublication`（发布快照，不可变）实体 — docs/17 §4 ANN-1 领域模型逐字。
//
// 不可变：`revisionId` 冻结指向发布那一刻的 `AnnouncementRevision`；
// `sequence` 每个 announcement 下递增（第几次发布）；`deliveryMode`
// BROADCAST/SILENT（首发必 BROADCAST，卡文《接口契约》400
// `INITIAL_PUBLICATION_MUST_BROADCAST`）；`recipientCount` 冻结（发布事务内
// 一次性写死，不随后续成员状态变化回填）。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  ManyToOne,
  JoinColumn,
} from "typeorm";
import { PrimaryGeneratedColumn } from "typeorm";
import { Announcement } from "./announcement.entity";
import { AnnouncementRevision } from "./announcement-revision.entity";

export type AnnouncementDeliveryMode = "BROADCAST" | "SILENT";

@Entity("announcement_publications")
@Index("idx_announcement_publications_announcement_sequence", ["announcementId", "sequence"], {
  unique: true,
})
export class AnnouncementPublication {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  announcementId!: string;

  @ManyToOne(() => Announcement, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "announcementId" })
  announcement!: Announcement;

  @Column({ type: "uuid" })
  revisionId!: string;

  @ManyToOne(() => AnnouncementRevision, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "revisionId" })
  revision!: AnnouncementRevision;

  /** 第几次发布（1 起递增），同一 announcement 下唯一。 */
  @Column({ type: "int" })
  sequence!: number;

  @Column({
    type: "enum",
    enum: ["BROADCAST", "SILENT"],
    enumName: "announcement_delivery_mode_enum",
  })
  deliveryMode!: AnnouncementDeliveryMode;

  /** 发布事务内冻结：BROADCAST=当时 ACTIVE 目标受众人数；SILENT=0（卡文逐字）。 */
  @Column({ type: "int" })
  recipientCount!: number;

  @Column({ type: "uuid" })
  publishedByMemberId!: string;

  @CreateDateColumn({ type: "timestamptz" })
  publishedAt!: Date;
}
