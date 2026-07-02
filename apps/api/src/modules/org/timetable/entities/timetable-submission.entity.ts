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

  /**
   * 转发截图或代填的操作人，可不同于 `memberId`。
   *
   * T02 审计转办（org 域归 T05 负责，见任务交付报告"转办必办"一节）：补
   * FK → `members(id)`，`ON DELETE SET NULL`——操作人离队不应连坐删除本条
   * 课表提交记录（课表数据本身仍归属 `memberId`，与"谁代为提交的"这条溯源
   * 信息可分离）。为支持 `SET NULL`，列本身必须允许为空，因此由原先的
   * 必填收紧改为可空；应用层"创建时必须传入操作人"的校验职责归课表模块
   * 服务层（数据库层放宽不代表业务层放宽）。
   */
  @Column({ type: "uuid", nullable: true })
  submittedByMemberId!: string | null;

  @ManyToOne(() => Member, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "submittedByMemberId" })
  submittedByMember!: Member | null;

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

  /**
   * `confirmStatus='confirmed'` 时必填。
   *
   * T02 审计转办同批次：补 FK → `members(id)`，`ON DELETE SET NULL`，理由与
   * `submittedByMemberId` 一致（操作人离队不应连坐删除本条课表提交记录）；
   * 本列此前已是 `nullable: true`，无需放宽，仅补充关系声明。
   */
  @Column({ type: "uuid", nullable: true })
  confirmedByMemberId!: string | null;

  @ManyToOne(() => Member, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "confirmedByMemberId" })
  confirmedByMember!: Member | null;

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
