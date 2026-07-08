// `HandoffPacket`（接力交接包）实体 — 《数据模型》§5.1（PRD §4.3"交接包"）。
//
// 关键决定（交付报告"关键决定"一节详述）：`generatedByBotActionLogId` 文档
// 标注"必填（Bot 自动打包生成，可追溯到具体动作）"，但 `BotActionLog` 实体
// 属于 T28（bot/orchestrator 核心框架）范围，本任务落地时尚未存在。与
// `../../task/entities/task.entity.ts` `currentReworkSourceApprovalId`/
// `projectId` 对"文档要求关联但目标实体未落地"场景的处理先例一致：暂以裸
// `uuid` 可空列落地（不建 FK），业务层"必填"约束延后到 T28/T30
// （`generate_handoff_packet` Bot 工具）落地时补齐；本任务的
// `POST /tasks/:id/handoff` 是人工直接调用路径（非 Bot 对话触发），该列
// 恒写 `null`，见 `../handoff.service.ts` `createHandoff()`。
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

@Entity("handoff_packets")
@Index("idx_handoff_packets_task_created", ["taskId", "createdAt"])
export class HandoffPacket {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  taskId!: string;

  @ManyToOne(() => Task, { onDelete: "CASCADE" })
  @JoinColumn({ name: "taskId" })
  task!: Task;

  /** 交接发起人（当前持有人）。 */
  @Column({ type: "uuid" })
  fromMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "fromMemberId" })
  fromMember!: Member;

  /** 接手人。 */
  @Column({ type: "uuid" })
  toMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "toMemberId" })
  toMember!: Member;

  /**
   * 交接发生时任务所处阶段，取值参考 `Task.progressStage`——数据模型字面
   * 类型为 TXT-S（单行文本），不是 ENUM-1，故本列不建 pg 枚举类型，仅在
   * 应用层与 `TaskProgressStage` 字面量集合保持一致（`../handoff.service.ts`
   * 写入时直接取自 `task.progressStage`，不接受客户端自由填写）。
   */
  @Column({ type: "varchar", length: 50 })
  handoffStage!: string;

  @Column({ type: "text" })
  progressSummary!: string;

  @Column({ type: "varchar", length: 500 })
  materialLocationUrl!: string;

  @Column({ type: "text" })
  completedSummary!: string;

  @Column({ type: "text" })
  remainingSummary!: string;

  @Column({ type: "text", nullable: true })
  notesAndPitfalls!: string | null;

  /** 见本文件头部"关键决定"：`BotActionLog`（T28）落地前恒为 `null`。 */
  @Column({ type: "uuid", nullable: true })
  generatedByBotActionLogId!: string | null;

  @Column({ type: "timestamptz" })
  pushedAt!: Date;

  @Column({ type: "timestamptz", nullable: true })
  acknowledgedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
