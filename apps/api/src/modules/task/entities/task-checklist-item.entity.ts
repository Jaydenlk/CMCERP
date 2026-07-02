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
   * 挂 SOP 来源，选填。`KnowledgeItem` 实体属于 T24（knowledge 域）范围，
   * 尚未落地，暂以裸 `uuid` 列落地，待 T24 落地后由该任务补充 `@ManyToOne` 关系。
   */
  @Column({ type: "uuid", nullable: true })
  sourceKnowledgeItemId!: string | null;

  @Column({ type: "boolean", default: false })
  isDone!: boolean;

  @Column({ type: "int" })
  sortOrder!: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
