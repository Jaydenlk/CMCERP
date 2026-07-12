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

export type TaskSyncStatus =
  | "pending"
  | "processing"
  | "succeeded"
  | "retry_wait"
  | "failed"
  | "conflicted"
  | "archived";

export const TASK_SYNC_STATUSES: readonly TaskSyncStatus[] = [
  "pending",
  "processing",
  "succeeded",
  "retry_wait",
  "failed",
  "conflicted",
  "archived",
];

@Entity("task_sync_bindings")
@Index("uq_task_sync_bindings_task", ["taskId"], { unique: true })
@Index("idx_task_sync_bindings_status", ["status"])
export class TaskSyncBinding {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  taskId!: string;

  @ManyToOne(() => Task, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "taskId" })
  task!: Task;

  @Column({ type: "varchar", length: 255, nullable: true })
  documentId!: string | null;

  @Column({ type: "varchar", length: 255, nullable: true })
  wikiNodeToken!: string | null;

  @Column({ type: "varchar", length: 255, nullable: true })
  bitableAppToken!: string | null;

  @Column({ type: "varchar", length: 255, nullable: true })
  bitableTableId!: string | null;

  @Column({ type: "varchar", length: 255, nullable: true })
  bitableRecordId!: string | null;

  @Column({ type: "int", default: 0 })
  erpVersion!: number;

  @Column({ type: "int", default: 0 })
  documentVersion!: number;

  @Column({ type: "int", default: 0 })
  bitableVersion!: number;

  @Column({ type: "timestamptz", nullable: true })
  lastSuccessfulSyncAt!: Date | null;

  @Column({
    type: "enum",
    enum: TASK_SYNC_STATUSES,
    enumName: "task_sync_status_enum",
    default: "pending",
  })
  status!: TaskSyncStatus;

  @Column({ type: "timestamptz", nullable: true })
  archivedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
