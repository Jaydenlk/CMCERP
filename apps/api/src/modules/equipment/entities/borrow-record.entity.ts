// `BorrowRecord`（借还记录，按分级简化流程）— 《数据模型》§7.3（PRD §4.5）。
//
// trap-6 红线：本实体 `status`（待审批/已批/已领/已还/逾期/驳回）是独立于
// `Equipment.status` 的第二条状态机（§7.3.1），守卫逻辑见
// `../borrow-record-state-machine.ts`，禁止与 `Equipment.status` 字段混写
// 或直接映射复制。
//
// 冲突检测索引（`(equipmentId, requestedStartAt, requestedEndAt)`）支撑
// 《架构》§5 危险区 `equipment/conflict-detector.ts` 的核心查询——同一设备
// 是否已有 `status` 属于 `pending_approval`/`approved`/`picked_up` 的重叠
// 记录；冲突检测必须在**提交申请前**触发（`equipment.service.ts`
// `createBorrowRecord()` 调用 `conflict-detector.ts`），不得等到审批阶段。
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
import { Equipment } from "./equipment.entity";
import { Member } from "../../org/entities/member.entity";
import { Task } from "../../task/entities/task.entity";

/** §7.3.1：低价值 `picked_up→returned`；高价值 `pending_approval→approved→picked_up→returned`；任一分支 `picked_up→overdue→returned`；高价值 `pending_approval→rejected`（终态）。 */
export type BorrowRecordStatus =
  | "pending_approval"
  | "approved"
  | "picked_up"
  | "returned"
  | "overdue"
  | "rejected";

@Entity("borrow_records")
@Index("idx_borrow_records_equipment_window", [
  "equipmentId",
  "requestedStartAt",
  "requestedEndAt",
])
@Index("idx_borrow_records_borrower_status", ["borrowerMemberId", "status"])
export class BorrowRecord {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  equipmentId!: string;

  @ManyToOne(() => Equipment, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "equipmentId" })
  equipment!: Equipment;

  @Column({ type: "uuid" })
  borrowerMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "borrowerMemberId" })
  borrower!: Member;

  /** 选填（"接任务后可一键申请所需设备"，PRD §4.5"与任务联动"）。 */
  @Column({ type: "uuid", nullable: true })
  relatedTaskId!: string | null;

  @ManyToOne(() => Task, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "relatedTaskId" })
  relatedTask!: Task | null;

  @Column({ type: "timestamptz" })
  requestedStartAt!: Date;

  /** 业务层校验大于 `requestedStartAt`（同《数据模型》§6 `Project.endAt>=startAt` 等跨字段规则"不在 DB 层重复实现"的既有原则，见 `equipment.service.ts` `createBorrowRecord()`）。 */
  @Column({ type: "timestamptz" })
  requestedEndAt!: Date;

  /** 高价值设备或需审批时必填（部长或器材管理员，见 `ApprovalRecord`）。 */
  @Column({ type: "uuid", nullable: true })
  approvedByMemberId!: string | null;

  @ManyToOne(() => Member, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "approvedByMemberId" })
  approvedByMember!: Member | null;

  /** `equipment.category.tier='high_value'` 时必填（领用时设备状态照片），业务层校验。与 `TimetableSubmission.rawImageAttachment` 同一处理手法：飞书"附件"字段落地为字符串数组列。 */
  @Column({ type: "text", array: true, nullable: true })
  conditionPhotoAttachment!: string[] | null;

  @Column({ type: "text", array: true, nullable: true })
  signatureAttachment!: string[] | null;

  @Column({
    type: "enum",
    enum: [
      "pending_approval",
      "approved",
      "picked_up",
      "returned",
      "overdue",
      "rejected",
    ],
    enumName: "borrow_record_status_enum",
  })
  status!: BorrowRecordStatus;

  @Column({ type: "timestamptz", nullable: true })
  pickedUpAt!: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  returnedAt!: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  overdueReminderSentAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
