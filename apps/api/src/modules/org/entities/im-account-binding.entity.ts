// `ImAccountBinding`（统一 IM 账号绑定）实体 — 《数据模型》§2.4。
//
// trap-5 提示（《任务卡》§0.3）：`imChannel` 取值集合仅
// `feishu`/`dingtalk`/`wecom`，与 `NotificationRule.channelsInOrder`/
// `NotificationRecord.channel`（另含 `sms`/`email`/`in_app`）取值集合不同，
// 本文件导出的 `ImAccountChannel` 类型禁止与通知模块共享同一 TS 定义。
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
import { Member } from "./member.entity";

export type ImAccountChannel = "feishu" | "dingtalk" | "wecom";

@Entity("im_account_bindings")
@Index("idx_im_bindings_channel_user", ["imChannel", "imUserId"], {
  unique: true,
})
@Index("idx_im_bindings_member_channel", ["memberId", "imChannel"], {
  unique: true,
})
export class ImAccountBinding {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  memberId!: string;

  @ManyToOne(() => Member, (member) => member.imAccountBindings, {
    onDelete: "CASCADE",
  })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  @Column({
    type: "enum",
    enum: ["feishu", "dingtalk", "wecom"],
    enumName: "im_account_channel_enum",
  })
  imChannel!: ImAccountChannel;

  @Column({ type: "varchar", length: 150 })
  imUserId!: string;

  @Column({ type: "boolean", default: false })
  isPrimary!: boolean;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
