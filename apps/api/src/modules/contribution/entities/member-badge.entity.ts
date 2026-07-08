// `MemberBadge`（成员-徽章授予记录）实体 — 《数据模型》§8.3（PRD §4.6）。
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
import { Badge } from "./badge.entity";

@Entity("member_badges")
@Index("idx_member_badges_member_badge_unique", ["memberId", "badgeId"], { unique: true })
export class MemberBadge {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  memberId!: string;

  @ManyToOne(() => Member, { onDelete: "CASCADE" })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  @Column({ type: "uuid" })
  badgeId!: string;

  @ManyToOne(() => Badge, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "badgeId" })
  badge!: Badge;

  @Column({ type: "timestamptz" })
  awardedAt!: Date;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
