import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from "typeorm";
import { Task } from "../../task/entities/task.entity";
import {
  TASK_SYNC_STATUSES,
  TaskSyncBinding,
} from "./task-sync-binding.entity";
import type { TaskSyncStatus } from "./task-sync-binding.entity";

export type SyncRunScope = "full" | "document" | "bitable";
export const SYNC_RUN_SCOPES: readonly SyncRunScope[] = ["full", "document", "bitable"];

export type SyncRunSource = "erp" | "document" | "bitable" | "system";
export const SYNC_RUN_SOURCES: readonly SyncRunSource[] = [
  "erp",
  "document",
  "bitable",
  "system",
];

@Entity("sync_runs")
@Index("idx_sync_runs_binding_started", ["bindingId", "startedAt"])
@Index("idx_sync_runs_status", ["status"])
export class SyncRun {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  bindingId!: string;

  @ManyToOne(() => TaskSyncBinding, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "bindingId" })
  binding!: TaskSyncBinding;

  @Column({ type: "uuid" })
  taskId!: string;

  @ManyToOne(() => Task, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "taskId" })
  task!: Task;

  @Column({ type: "enum", enum: SYNC_RUN_SCOPES, enumName: "sync_run_scope_enum" })
  scope!: SyncRunScope;

  @Column({ type: "enum", enum: SYNC_RUN_SOURCES, enumName: "sync_run_source_enum" })
  source!: SyncRunSource;

  @Column({
    type: "enum",
    enum: TASK_SYNC_STATUSES,
    enumName: "task_sync_status_enum",
    default: "pending",
  })
  status!: TaskSyncStatus;

  @Column({ type: "int", default: 0 })
  attemptedCount!: number;

  @Column({ type: "int", default: 0 })
  succeededCount!: number;

  @Column({ type: "int", default: 0 })
  failedCount!: number;

  @Column({ type: "int", default: 0 })
  conflictCount!: number;

  @Column({ type: "timestamptz", default: () => "now()" })
  startedAt!: Date;

  @Column({ type: "timestamptz", nullable: true })
  finishedAt!: Date | null;

  @Column({ type: "varchar", length: 500, nullable: true })
  errorSummary!: string | null;
}
