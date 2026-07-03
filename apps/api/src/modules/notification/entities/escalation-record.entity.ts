// `EscalationRecord`（超时升级记录）实体 — 《数据模型》§11.3，PRD §4.12/§8。
//
// 判据核对：`sourceTaskId` 指向 `Task`（不指向 `ApprovalRecord`——T13 尚未
// 落地，且《数据模型》§11.3 字段表本身写的就是 `LINK → Task`，本实体设计
// 不依赖 `ApprovalRecord` 是否存在，详见交付报告"关键决定"一节"T13 回填
// 范围说明"）。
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
import { Task } from "../../task/entities/task.entity";
import { Member } from "../../org/entities/member.entity";

export type EscalationSourceType =
  | "task_response_timeout"
  | "creative_video_dual_review_timeout";

export const ESCALATION_SOURCE_TYPES: readonly EscalationSourceType[] = [
  "task_response_timeout",
  "creative_video_dual_review_timeout",
];

@Entity("escalation_records")
@Index("idx_escalation_records_source", ["sourceTaskId", "sourceType"])
export class EscalationRecord {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({
    type: "enum",
    enum: ESCALATION_SOURCE_TYPES,
    enumName: "escalation_source_type_enum",
  })
  sourceType!: EscalationSourceType;

  @Column({ type: "uuid" })
  sourceTaskId!: string;

  @ManyToOne(() => Task, { onDelete: "CASCADE" })
  @JoinColumn({ name: "sourceTaskId" })
  sourceTask!: Task;

  /**
   * `task_response_timeout`=3（`.env NOTIFICATION_ESCALATION_HOURS`），
   * `creative_video_dual_review_timeout`=48（`.env
   * CREATIVE_VIDEO_REVIEW_TIMEOUT_HOURS`），《架构》§7。
   */
  @Column({ type: "int" })
  thresholdHours!: number;

  @Column({ type: "timestamptz" })
  triggeredAt!: Date;

  /** 部长/主席（PRD D7：指导老师不可用时主席可代审，48 小时超时升级通知主席跟进）。 */
  @Column({ type: "uuid" })
  escalatedToMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "escalatedToMemberId" })
  escalatedToMember!: Member;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
