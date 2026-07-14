import { Check, Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from "typeorm";
import { Task } from "../../task/entities/task.entity";

export type SyncBatchSource = "cron" | "manual" | "bot";
export const SYNC_BATCH_SOURCES: readonly SyncBatchSource[] = ["cron", "manual", "bot"];
export type SyncBatchScope = "all" | "task";
export const SYNC_BATCH_SCOPES: readonly SyncBatchScope[] = ["all", "task"];
export type SyncBatchStatus = "pending" | "processing" | "succeeded" | "failed" | "conflicted";
export const SYNC_BATCH_STATUSES: readonly SyncBatchStatus[] = ["pending", "processing", "succeeded", "failed", "conflicted"];

@Entity("sync_batches")
@Check("chk_sync_batch_scope_task", `("scope" = 'all' AND "scopeTaskId" IS NULL) OR ("scope" = 'task' AND "scopeTaskId" IS NOT NULL)`)
@Check("chk_sync_batch_counters_nonnegative", '"scannedCount" >= 0 AND "succeededCount" >= 0 AND "failedCount" >= 0 AND "conflictedCount" >= 0 AND "orphanDocumentsCount" >= 0 AND "missingBitableRecordsCount" >= 0 AND "missingBindingsCount" >= 0')
@Check("chk_sync_batch_finished_time", `("status" IN ('pending','processing') AND "finishedAt" IS NULL) OR ("status" IN ('succeeded','failed','conflicted') AND "finishedAt" IS NOT NULL)`)
@Check("chk_sync_batch_request_key_nonblank", `"requestKey" !~ '^[[:space:]]*$'`)
@Check("chk_sync_batch_recovered_count_nonnegative", `"recoveredCount" >= 0`)
@Index("idx_sync_batches_status_started", ["status", "startedAt"])
@Index("uq_sync_batches_request_key", ["requestKey"], { unique: true })
export class SyncBatch {
  @PrimaryGeneratedColumn("uuid") id!: string;
  @Column({ type: "varchar", length: 255 }) requestKey!: string;
  @Column({ type: "enum", enum: SYNC_BATCH_SOURCES, enumName: "sync_batch_source_enum" }) source!: SyncBatchSource;
  @Column({ type: "enum", enum: SYNC_BATCH_SCOPES, enumName: "sync_batch_scope_enum" }) scope!: SyncBatchScope;
  @Column({ type: "uuid", nullable: true }) scopeTaskId!: string | null;
  @ManyToOne(() => Task, { onDelete: "RESTRICT", nullable: true })
  @JoinColumn({ name: "scopeTaskId", foreignKeyConstraintName: "FK_sync_batches_scopeTaskId" }) scopeTask!: Task | null;
  @Column({ type: "enum", enum: SYNC_BATCH_STATUSES, enumName: "sync_batch_status_enum", default: "pending" }) status!: SyncBatchStatus;
  @Column({ type: "int", default: 0 }) scannedCount!: number;
  @Column({ type: "int", default: 0 }) succeededCount!: number;
  @Column({ type: "int", default: 0 }) failedCount!: number;
  @Column({ type: "int", default: 0 }) conflictedCount!: number;
  @Column({ type: "int", default: 0 }) orphanDocumentsCount!: number;
  @Column({ type: "int", default: 0 }) missingBitableRecordsCount!: number;
  @Column({ type: "int", default: 0 }) missingBindingsCount!: number;
  @Column({ type: "int", default: 0 }) recoveredCount!: number;
  @Column({ type: "timestamptz", default: () => "now()" }) startedAt!: Date;
  @Column({ type: "timestamptz", nullable: true }) finishedAt!: Date | null;
  @Column({ type: "varchar", length: 500, nullable: true }) summary!: string | null;
}
