// `RecruitmentApplication`（招新报名，飞书原生表单同步而来）实体 —
// 《数据模型》§12.1（PRD §4.13）。
//
// 红线（《任务卡》T39 禁止触碰清单第1条，《数据模型》§17.1 判据原文，
// 挂在《接口》§3.11 `GET /recruitment/applications` 一行）：本实体是
// **飞书→系统单向**同步，系统只读同步表单原始字段（`feishuFormRecordId`/
// `name`/`phone`/`email`/`photoAttachment`/`signatureAttachment`），只允许
// 系统侧回写自身的 `status`/`mergedIntoMemberId` 等派生字段，不回写表单
// 原始字段——`../recruitment.service.ts` 的写入口逐条对应本红线：
//   - `syncFromFeishu()`（同步）只 upsert 表单原始字段（含首次插入时
//     `status` 落默认值 `submitted`），已存在记录只更新原始字段不触碰
//     `status`/`mergedIntoMemberId`。
//   - `reviewApplication()`/`mergeApplication()` 只写 `status`/
//     `mergedIntoMemberId`，不touch原始字段。
//
// trap-1 提示（《任务卡》§0.3）：`status` 字段同名出现在十余个实体上但各自
// 状态机独立；本实体状态机守卫见同目录
// `recruitment-application-status.state-machine.ts`，禁止抽成通用
// `setStatus()` 工具函数跨实体复用。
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

/** 状态机取值集合，见 §12.1.1；守卫方法见 `recruitment-application-status.state-machine.ts` */
export type RecruitmentApplicationStatus =
  | "submitted"
  | "pending_review"
  | "approved"
  | "rejected"
  | "onboarded";

@Entity("recruitment_applications")
@Index("idx_recruitment_applications_dedup_key", ["dedupKey"])
export class RecruitmentApplication {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  /** 飞书原生表单记录 ID，系统只读同步（§12.1 字段表）。 */
  @Index("idx_recruitment_applications_feishu_record", { unique: true })
  @Column({ type: "varchar", length: 100, unique: true })
  feishuFormRecordId!: string;

  @Column({ type: "varchar", length: 100 })
  name!: string;

  @Column({ type: "varchar", length: 30 })
  phone!: string;

  /** PRD §4.13"必填邮箱"新增约束。 */
  @Column({ type: "varchar", length: 200 })
  email!: string;

  /** 附件——飞书原生表单同步产物存原始 URL/token 列表，非本地二进制存储。 */
  @Column({ type: "jsonb" })
  photoAttachment!: string[];

  @Column({ type: "jsonb" })
  signatureAttachment!: string[];

  @Index("idx_recruitment_applications_status")
  @Column({
    type: "enum",
    enum: ["submitted", "pending_review", "approved", "rejected", "onboarded"],
    enumName: "recruitment_application_status_enum",
    default: "submitted",
  })
  status!: RecruitmentApplicationStatus;

  /** 手机号规范化后的去重键，与邀请码注册路径自动去重合并（PRD §4.13）。 */
  @Column({ type: "varchar", length: 30 })
  dedupKey!: string;

  /** `status='onboarded'` 时必填（应用层校验）。 */
  @Column({ type: "uuid", nullable: true })
  mergedIntoMemberId!: string | null;

  @ManyToOne(() => Member, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "mergedIntoMemberId" })
  mergedIntoMember!: Member | null;

  /** 供《接口》§3.11 行1"同步延迟/失败返回上次成功同步数据"判据使用。 */
  @Column({ type: "timestamptz", nullable: true })
  lastSyncedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
