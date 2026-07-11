// `AnnouncementRevision`（公告版本，不可变）实体 — docs/17 §4 ANN-1 领域模型逐字。
//
// 不可变（immutable）：一旦写入，本表任何行都不会被 UPDATE——`PATCH
// /announcements/:id` 的语义是"新建一行 revisionNumber+1"，绝不修改旧行
// （卡文"明确禁止"第4条："编辑不得直改 published revision"）。
//
// 约束（卡文《固定领域模型》逐字）：
// - `(announcementId, revisionNumber)` 唯一；
// - `title` ≤120 字符；
// - `bodyMarkdown` ≤5000 字符，禁原始 HTML 标签 / `javascript:` URL，命中
//   直接 400（校验逻辑见 `../announcement-content.util.ts`，服务层调用）；
// - `audienceKind` 四选一 + `audienceValues` 随 kind 约束（PUBLIC/ALL_MEMBERS
//   无需 values；DEPARTMENTS 取值须 ⊆ `MemberDepartment`；ROLES 取值须 ⊆
//   `MemberBaseRole`，语义对齐 `Member.department`/`Member.baseRole` 两个既有
//   枚举维度，不新造平行概念）；
// - event 时间约束：`eventStartAt`/`eventEndAt` 均可选，若都提供则
//   `eventEndAt >= eventStartAt`。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  ManyToOne,
  JoinColumn,
  PrimaryGeneratedColumn,
} from "typeorm";
import { Announcement } from "./announcement.entity";
import { Member } from "../../org/entities/member.entity";

export type AnnouncementAudienceKind =
  | "PUBLIC"
  | "ALL_MEMBERS"
  | "DEPARTMENTS"
  | "ROLES";

@Entity("announcement_revisions")
@Index("idx_announcement_revisions_announcement_revision", ["announcementId", "revisionNumber"], {
  unique: true,
})
export class AnnouncementRevision {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  announcementId!: string;

  @ManyToOne(() => Announcement, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "announcementId" })
  announcement!: Announcement;

  @Column({ type: "int" })
  revisionNumber!: number;

  @Column({ type: "varchar", length: 120 })
  title!: string;

  @Column({ type: "varchar", length: 5000 })
  bodyMarkdown!: string;

  @Column({
    type: "enum",
    enum: ["PUBLIC", "ALL_MEMBERS", "DEPARTMENTS", "ROLES"],
    enumName: "announcement_audience_kind_enum",
  })
  audienceKind!: AnnouncementAudienceKind;

  /** DEPARTMENTS→`MemberDepartment[]`；ROLES→`MemberBaseRole[]`；PUBLIC/ALL_MEMBERS→空数组。 */
  @Column({ type: "jsonb", default: () => "'[]'::jsonb" })
  audienceValues!: string[];

  @Column({ type: "timestamptz", nullable: true })
  eventStartAt!: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  eventEndAt!: Date | null;

  @Column({ type: "uuid" })
  createdByMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "createdByMemberId" })
  createdByMember!: Member;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;
}
