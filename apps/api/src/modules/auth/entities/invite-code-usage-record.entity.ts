// `InviteCodeUsageRecord`（邀请码使用记录）实体 — 《数据模型》§12.3。
// 归属说明同 `invite-code.entity.ts` 头部注释：T03 落地表结构与写入逻辑，
// T39 直接复用。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { InviteCode } from "./invite-code.entity";

@Entity("invite_code_usage_records")
@Index("idx_invite_code_usage_unique", ["inviteCodeId", "usedByMemberId"], {
  unique: true,
})
export class InviteCodeUsageRecord {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  inviteCodeId!: string;

  @ManyToOne(() => InviteCode, { onDelete: "CASCADE" })
  @JoinColumn({ name: "inviteCodeId" })
  inviteCode!: InviteCode;

  /** 注册成功后生成的成员（《数据模型》§12.3），本表与 `members` 建立 FK */
  @Column({ type: "uuid" })
  usedByMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "CASCADE" })
  @JoinColumn({ name: "usedByMemberId" })
  usedByMember!: Member;

  @Column({ type: "timestamptz" })
  usedAt!: Date;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;
}
