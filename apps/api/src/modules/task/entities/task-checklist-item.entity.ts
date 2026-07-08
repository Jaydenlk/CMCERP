// `TaskChecklistItem`（子任务/清单项，可挂 SOP）实体 — 《数据模型》§4.5
// （PRD §4.2.8）。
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
import { Task } from "./task.entity";
import { KnowledgeItem } from "../../knowledge/entities/knowledge-item.entity";

@Entity("task_checklist_items")
@Index("idx_task_checklist_items_task_sort", ["taskId", "sortOrder"])
export class TaskChecklistItem {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  taskId!: string;

  @ManyToOne(() => Task, { onDelete: "CASCADE" })
  @JoinColumn({ name: "taskId" })
  task!: Task;

  @Column({ type: "varchar", length: 200 })
  title!: string;

  /**
   * 挂 SOP 来源，选填。T24 落地 `KnowledgeItem` 后补充本 `@ManyToOne` 关系 +
   * FK（`ON DELETE SET NULL`——知识条目被清理不应连坐删除任务清单项，同
   * `Task.currentReworkSourceApproval` 对 `ApprovalRecord` 的既有处理先例），
   * FK 约束在 `../../../migrations/1783130000000-create-knowledge-items.ts`
   * 内以 `ALTER TABLE` 追加到既有 `task_checklist_items` 表。
   */
  @Column({ type: "uuid", nullable: true })
  sourceKnowledgeItemId!: string | null;

  @ManyToOne(() => KnowledgeItem, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "sourceKnowledgeItemId" })
  sourceKnowledgeItem!: KnowledgeItem | null;

  @Column({ type: "boolean", default: false })
  isDone!: boolean;

  @Column({ type: "int" })
  sortOrder!: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
