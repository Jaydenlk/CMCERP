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
  "chk_sync_outbox_payload_shape",
  `jsonb_typeof("payload") = 'object' AND ("payload" ? 'operation') AND ("payload" ? 'target') AND ("payload"->>'operation') IS NOT NULL AND ("payload"->>'target') IS NOT NULL AND ("payload"->>'operation') = "operation"::text AND ("payload"->>'target') IN ('document', 'bitable') AND (("operation" = 'upsert' AND ("payload" ? 'changedFields') AND "public"."is_sync_outbox_string_array"("payload"->'changedFields')) OR ("operation" = 'archive' AND NOT ("payload" ? 'changedFields')))`,
)
@Check(
  "chk_sync_outbox_retry_time",
  `("status" = 'retry_wait' AND "nextAttemptAt" IS NOT NULL) OR ("status" <> 'retry_wait' AND "nextAttemptAt" IS NULL)`,
)
@Check(
  "chk_sync_outbox_processed_time",
  `("status" IN ('succeeded', 'failed', 'archived') AND "processedAt" IS NOT NULL) OR ("status" NOT IN ('succeeded', 'failed', 'archived') AND "processedAt" IS NULL)`,
)
@Index("uq_sync_outbox_idempotency_key", ["idempotencyKey"], { unique: true })
@Index("idx_sync_outbox_status_next_attempt", ["status", "nextAttemptAt"])
export class SyncOutbox {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  bindingId!: string;

  @ManyToOne(() => TaskSyncBinding, { onDelete: "RESTRICT" })
  @JoinColumn({
    name: "bindingId",
    foreignKeyConstraintName: "FK_sync_outbox_bindingId",
  })
  binding!: TaskSyncBinding;

  @Column({
    type: "enum",
    enum: SYNC_OUTBOX_OPERATIONS,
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
