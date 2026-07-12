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
import {
  TASK_SYNC_STATUSES,
  TaskSyncBinding,
} from "./task-sync-binding.entity";
import type { TaskSyncStatus } from "./task-sync-binding.entity";

export type JsonPrimitive = boolean | number | string | null;
export type JsonValue = JsonPrimitive | JsonObject | readonly JsonValue[];
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

export type SyncOutboxOperation = "upsert" | "archive";
export const SYNC_OUTBOX_OPERATIONS: readonly SyncOutboxOperation[] = [
  "upsert",
  "archive",
];

export interface SyncOperationPayload extends JsonObject {
  readonly taskId: string;
  readonly changedFields: readonly string[];
}

@Entity("sync_outbox")
@Index("uq_sync_outbox_idempotency_key", ["idempotencyKey"], { unique: true })
@Index("idx_sync_outbox_status_next_attempt", ["status", "nextAttemptAt"])
export class SyncOutbox {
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

  @Column({
    type: "enum",
    enum: SYNC_OUTBOX_OPERATIONS,
    enumName: "sync_outbox_operation_enum",
  })
  operation!: SyncOutboxOperation;

  @Column({ type: "jsonb" })
  readonly payload!: SyncOperationPayload;

  @Column({ type: "varchar", length: 255 })
  idempotencyKey!: string;

  @Column({ type: "int", default: 0 })
  attempts!: number;

  @Column({ type: "timestamptz", nullable: true })
  nextAttemptAt!: Date | null;

  @Column({
    type: "enum",
    enum: TASK_SYNC_STATUSES,
    enumName: "task_sync_status_enum",
    default: "pending",
  })
  status!: TaskSyncStatus;

  @Column({ type: "varchar", length: 500, nullable: true })
  lastErrorSummary!: string | null;

  @Column({ type: "timestamptz", nullable: true })
  processedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
