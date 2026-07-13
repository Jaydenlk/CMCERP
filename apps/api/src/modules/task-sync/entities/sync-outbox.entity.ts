import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { TaskSyncBinding } from "./task-sync-binding.entity";

export type SyncOutboxOperation = "upsert" | "archive";
export const SYNC_OUTBOX_OPERATIONS: readonly SyncOutboxOperation[] = [
  "upsert",
  "archive",
];

export type SyncTarget = "document" | "bitable";
export const SYNC_TARGETS: readonly SyncTarget[] = ["document", "bitable"];

export type SyncOutboxStatus =
  | "pending"
  | "processing"
  | "succeeded"
  | "retry_wait"
  | "failed"
  | "archived";
export const SYNC_OUTBOX_STATUSES: readonly SyncOutboxStatus[] = [
  "pending",
  "processing",
  "succeeded",
  "retry_wait",
  "failed",
  "archived",
];

export interface SyncUpsertPayload {
  readonly operation: "upsert";
  readonly target: SyncTarget;
  readonly changedFields: readonly string[];
}

export interface SyncArchivePayload {
  readonly operation: "archive";
  readonly target: SyncTarget;
}

export type SyncOperationPayload = SyncUpsertPayload | SyncArchivePayload;

@Entity("sync_outbox")
@Check("chk_sync_outbox_attempts_nonnegative", '"attempts" >= 0')
@Check(
  "chk_sync_outbox_payload_operation",
  `("payload"->>'operation') IS NOT NULL AND ("payload"->>'operation') = "operation"::text`,
)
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
    enum: SYNC_OUTBOX_STATUSES,
    enumName: "sync_outbox_status_enum",
    default: "pending",
  })
  status!: SyncOutboxStatus;

  @Column({ type: "varchar", length: 500, nullable: true })
  lastErrorSummary!: string | null;

  @Column({ type: "timestamptz", nullable: true })
  processedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
