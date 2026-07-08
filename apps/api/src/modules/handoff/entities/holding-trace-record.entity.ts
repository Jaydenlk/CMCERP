// `HoldingTraceRecord`（持有轨迹记录）实体 — 《数据模型》§5.2（PRD §4.3
// "持有轨迹记录"/§4.6"接力段落"）。
//
// 红线（《任务卡》T16"禁止触碰清单"）：交接必须在同一事务内结束当前持有段
// 并新开一段，不得产生持有轨迹断层——事务边界落在 `../handoff.service.ts`
// `createHandoff()`，本文件只定义字段结构。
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
import { Task } from "../../task/entities/task.entity";
import { HandoffPacket } from "./handoff-packet.entity";

@Entity("holding_trace_records")
@Index("idx_holding_trace_records_task_start", ["taskId", "startAt"])
export class HoldingTraceRecord {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  taskId!: string;

  @ManyToOne(() => Task, { onDelete: "CASCADE" })
  @JoinColumn({ name: "taskId" })
  task!: Task;

  /** 该时段任务持有人。 */
  @Column({ type: "uuid" })
  holderMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "holderMemberId" })
  holderMember!: Member;

  /** 做了哪一段，如"拍摄""初剪"；本实现取自交接发生时的 `Task.progressStage`。 */
  @Column({ type: "varchar", length: 50 })
  stageLabel!: string;

  @Column({ type: "timestamptz" })
  startAt!: Date;

  /** 为空表示当前仍在持有。 */
  @Column({ type: "timestamptz", nullable: true })
  endAt!: Date | null;

  /** 因交接产生的持有段时必填该关联，首段（无前序交接）为空。 */
  @Column({ type: "uuid", nullable: true })
  relatedHandoffPacketId!: string | null;

  @ManyToOne(() => HandoffPacket, { onDelete: "RESTRICT", nullable: true })
  @JoinColumn({ name: "relatedHandoffPacketId" })
  relatedHandoffPacket!: HandoffPacket | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
