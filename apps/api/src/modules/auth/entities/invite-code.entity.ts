// `InviteCode`（网站邀请码）实体 — 《数据模型》§12.2。
//
// 归属说明：本实体最终由 T39（recruitment 域，`docs/06-任务拆分与任务卡.md`
// 行 1473）落地管理端（生成/列表/作废）REST 接口；但 T03（auth）依赖本实体
// 支撑 `POST /auth/invite-code/validate`、`POST /auth/invite-code/register`
// 两个端点先行落地表结构与"校验+原子消费"逻辑，T39 直接复用本文件与
// `auth.service.ts` 已实现的并发控制（《任务卡》T39 行 1483 显式登记），
// 不重复建表。
//
// trap-1 提示（《任务卡》§0.3）：`status` 字段同名出现在十余个实体上但各自
// 状态机独立；本实体的状态机守卫见同目录 `invite-code-status.state-machine.ts`，
// 禁止与 `Member.status`/`TimetableSubmission.confirmStatus` 等共享守卫函数。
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

export type InviteCodeType = "single_use" | "batch";

/** 状态机取值集合，见 §12.2.1；守卫方法见 `invite-code-status.state-machine.ts` */
export type InviteCodeStatus = "active" | "exhausted" | "expired" | "revoked";

@Entity("invite_codes")
@Index("idx_invite_codes_status_expires", ["status", "expiresAt"])
export class InviteCode {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Index("idx_invite_codes_value", { unique: true })
  @Column({ type: "varchar", length: 64, unique: true })
  codeValue!: string;

  @Column({
    type: "enum",
    enum: ["single_use", "batch"],
    enumName: "invite_code_type_enum",
  })
  codeType!: InviteCodeType;

  /** `codeType='single_use'` 时恒为 1（应用层校验，见 `auth.service.ts`） */
  @Column({ type: "int" })
  maxUses!: number;

  @Column({ type: "int", default: 0 })
  usedCount!: number;

  @Column({ type: "timestamptz" })
  expiresAt!: Date;

  /** 创建人（部长/管理员，PRD §4.13）。`Member` 已由 T02 落地，直接建 FK。 */
  @Column({ type: "uuid" })
  createdByMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "createdByMemberId" })
  createdByMember!: Member;

  @Index("idx_invite_codes_status")
  @Column({
    type: "enum",
    enum: ["active", "exhausted", "expired", "revoked"],
    enumName: "invite_code_status_enum",
    default: "active",
  })
  status!: InviteCodeStatus;

  /** `status='revoked'` 时必填（应用层校验） */
  @Column({ type: "timestamptz", nullable: true })
  revokedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
