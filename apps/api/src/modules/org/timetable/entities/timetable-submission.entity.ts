// `TimetableSubmission`（课表提交批次，含 OCR 结果与确认状态机）实体
// — 《数据模型》§3.2。
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { Member } from "../../entities/member.entity";
import { TimetableSlot } from "./timetable-slot.entity";

export type TimetableSubmitChannel =
  | "bot_ocr"
  | "dept_head_fill"
  | "project_leader_fill"
  | "admin_fill";

/**
 * `confirmStatus` 状态机取值集合 — 《数据模型》§3.2 字段表列出 4 个枚举值，
 * 但状态机可达状态见 §3.2.1（该节与 §15 状态机总表口径一致，只定义 3 个
 * 状态间的迁移：`pending_confirmation`→`confirmed`、
 * `pending_confirmation`→`flagged_incorrect`、`flagged_incorrect`→
 * `pending_confirmation`）。`corrected` 为字段表登记的第 4 个取值但当前
 * 未出现在 §3.2.1 迁移图与 §15 总表中，属于文档内部未完全对齐之处；本任务
 * 遵循 §3.2.1/§15（状态机权威定义节）作为守卫的可达迁移依据，`corrected`
 * 仅为字段类型 1:1 对齐保留（不做守卫层可达性支持），已在交付报告中登记
 * 供人工复核，不在本任务自行改写数据模型文档。
 */
export type TimetableConfirmStatus =
  | "pending_confirmation"
  | "confirmed"
  | "flagged_incorrect"
  | "corrected";

@Entity("timetable_submissions")
export class TimetableSubmission {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  /** 课表归属人 */
  @Column({ type: "uuid" })
  memberId!: string;

  @ManyToOne(() => Member, { onDelete: "CASCADE" })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  @Column({
    type: "enum",
    enum: ["bot_ocr", "dept_head_fill", "project_leader_fill", "admin_fill"],
    enumName: "timetable_submit_channel_enum",
  })
  submitChannel!: TimetableSubmitChannel;

  /** 转发截图或代填的操作人，可不同于 `memberId` */
  @Column({ type: "uuid" })
  submittedByMemberId!: string;

  /** `submitChannel='bot_ocr'` 时必填 */
  @Column({ type: "text", array: true, nullable: true })
  rawImageAttachment!: string[] | null;

  /**
   * OCR 结构化原始输出，`[能力缺口]`：飞书多维表格无 JSON 字段，
   * 同步时降级为多行文本（《数据模型》§0 `JSON-DEGRADE` 备注）。
   */
  @Column({ type: "jsonb", nullable: true })
  ocrRawResult!: unknown | null;

  @Column({
    type: "enum",
    enum: ["pending_confirmation", "confirmed", "flagged_incorrect", "corrected"],
    enumName: "timetable_confirm_status_enum",
    default: "pending_confirmation",
  })
  confirmStatus!: TimetableConfirmStatus;

  /** `confirmStatus='confirmed'` 时必填 */
  @Column({ type: "uuid", nullable: true })
  confirmedByMemberId!: string | null;

  @Column({ type: "timestamptz", nullable: true })
  confirmedAt!: Date | null;

  /** `confirmStatus='flagged_incorrect'` 时建议填写 */
  @Column({ type: "text", nullable: true })
  correctionNote!: string | null;

  @OneToMany(() => TimetableSlot, (slot) => slot.submission)
  slots!: TimetableSlot[];

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
