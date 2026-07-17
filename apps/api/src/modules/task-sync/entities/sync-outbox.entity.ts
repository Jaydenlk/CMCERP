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
import { SyncRun } from "./sync-run.entity";
import type { JsonValue } from "./sync-snapshot.entity";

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
export interface SyncProviderReceipt {
  readonly resourceId?: string;
  readonly revision?: number;
}

@Entity("sync_outbox")
@Check(
  "chk_sync_outbox_attempts_lifecycle",
  `("status" = 'pending' AND "attempts" = 0) OR ("status" = 'retry_wait' AND "attempts" BETWEEN 1 AND 3) OR ("status" IN ('processing', 'succeeded', 'failed') AND "attempts" BETWEEN 1 AND 4) OR ("status" = 'archived' AND "attempts" BETWEEN 0 AND 4)`,
)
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
@Check("chk_sync_outbox_generation_positive", '"generation" > 0')
@Check("chk_sync_outbox_desired_patch_shape", `(jsonb_typeof("desiredPatch") = 'object'::text)`)
@Check("chk_sync_outbox_provider_receipt_safe", `("providerReceipt" IS NULL OR (jsonb_typeof("providerReceipt") = 'object'::text AND ("providerReceipt" - 'resourceId' - 'revision') = '{}'::jsonb AND (NOT ("providerReceipt" ? 'resourceId') OR jsonb_typeof("providerReceipt"->'resourceId') = 'string'::text) AND (NOT ("providerReceipt" ? 'revision') OR (jsonb_typeof("providerReceipt"->'revision') = 'number'::text AND ("providerReceipt"->>'revision') ~ '^(0|[1-9][0-9]*)$'))))`)
@Check("chk_sync_outbox_lease", `("status" = 'processing' AND "leaseUntil" IS NOT NULL AND "claimedBy" IS NOT NULL) OR ("status" <> 'processing' AND "leaseUntil" IS NULL AND "claimedBy" IS NULL)`)
@Check(
  "chk_sync_outbox_error_facts",
  `("status" IN ('retry_wait', 'failed') AND "lastErrorSummary" IS NOT NULL AND "lastErrorKind" IS NOT NULL AND "lastErrorRetriable" IS NOT NULL) OR ("status" NOT IN ('retry_wait', 'failed') AND "lastErrorSummary" IS NULL AND "lastErrorKind" IS NULL AND "lastErrorRetriable" IS NULL)`,
)
@Index("uq_sync_outbox_idempotency_key", ["idempotencyKey"], { unique: true })
@Index("idx_sync_outbox_status_next_attempt", ["status", "nextAttemptAt"])
@Index("idx_sync_outbox_status_lease", ["status", "leaseUntil"])
@Index(
  "idx_sync_outbox_unreported_terminal_failure",
  ["processedAt", "createdAt", "id"],
  {
    where: `"status" = 'failed' AND "terminalFailureReportedAt" IS NULL`,
  },
)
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

  @Column({ type: "uuid" }) readonly runId!: string;
  @ManyToOne(() => SyncRun, { onDelete: "RESTRICT" })
  @JoinColumn([
    {
      name: "runId",
      referencedColumnName: "id",
      foreignKeyConstraintName: "FK_sync_outbox_run_identity",
    },
    { name: "bindingId", referencedColumnName: "bindingId" },
    { name: "generation", referencedColumnName: "candidateGeneration" },
  ])
  run!: SyncRun;

  @Column({ type: "int" }) readonly generation!: number;
  @Column({ type: "jsonb" }) readonly desiredPatch!: Readonly<Record<string, JsonValue>>;
  @Column({ type: "varchar", length: 255, nullable: true }) readonly expectedTargetVersionOrFingerprint!: string | null;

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

  @Column({ type: "varchar", length: 64, nullable: true })
  lastErrorKind!: string | null;

  @Column({ type: "boolean", nullable: true })
  lastErrorRetriable!: boolean | null;

  @Column({ type: "timestamptz", nullable: true })
  processedAt!: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  terminalFailureReportedAt!: Date | null;

  @Column({ type: "timestamptz", nullable: true }) leaseUntil!: Date | null;
  @Column({ type: "varchar", length: 100, nullable: true }) claimedBy!: string | null;
  @Column({ type: "jsonb", nullable: true }) providerReceipt!: SyncProviderReceipt | null;
  @Column({ type: "varchar", length: 255, nullable: true }) providerRequestId!: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
