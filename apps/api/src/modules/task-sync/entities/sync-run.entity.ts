import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from "typeorm";
import { TaskSyncBinding } from "./task-sync-binding.entity";
import { SyncBatch } from "./sync-batch.entity";

export type SyncRunScope = "full" | "document" | "bitable";
export const SYNC_RUN_SCOPES: readonly SyncRunScope[] = ["full", "document", "bitable"];

export type SyncRunSource = "erp" | "document" | "bitable" | "system";
export const SYNC_RUN_SOURCES: readonly SyncRunSource[] = [
  "erp",
  "document",
  "bitable",
  "system",
];

export type SyncRunStatus =
  | "pending"
  | "processing"
  | "succeeded"
  | "failed"
  | "conflicted";
export const SYNC_RUN_STATUSES: readonly SyncRunStatus[] = [
  "pending",
  "processing",
  "succeeded",
  "failed",
  "conflicted",
];

@Entity("sync_runs")
@Check(
  "chk_sync_run_counters_nonnegative",
  '"attemptedCount" >= 0 AND "succeededCount" >= 0 AND "failedCount" >= 0 AND "conflictCount" >= 0',
)
@Check(
  "chk_sync_run_result_counts",
  '"succeededCount" + "failedCount" + "conflictCount" <= "attemptedCount"',
)
@Check(
  "chk_sync_run_finished_time",
  `("status" IN ('pending', 'processing') AND "finishedAt" IS NULL) OR ("status" IN ('succeeded', 'failed', 'conflicted') AND "finishedAt" IS NOT NULL)`,
)
@Index("uq_sync_runs_id_binding", ["id", "bindingId"], { unique: true })
@Index("idx_sync_runs_binding_started", ["bindingId", "startedAt"])
@Index("idx_sync_runs_status", ["status"])
export class SyncRun {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  bindingId!: string;

  @ManyToOne(() => TaskSyncBinding, { onDelete: "RESTRICT" })
  @JoinColumn({
    name: "bindingId",
    foreignKeyConstraintName: "FK_sync_runs_bindingId",
  })
  binding!: TaskSyncBinding;

  @Column({ type: "uuid", nullable: true }) batchId!: string | null;
  @ManyToOne(() => SyncBatch, { onDelete: "RESTRICT", nullable: true })
  @JoinColumn({ name: "batchId", foreignKeyConstraintName: "FK_sync_runs_batchId" }) batch!: SyncBatch | null;

  @Column({ type: "enum", enum: SYNC_RUN_SCOPES, enumName: "sync_run_scope_enum" })
  scope!: SyncRunScope;

  @Column({ type: "enum", enum: SYNC_RUN_SOURCES, enumName: "sync_run_source_enum" })
  source!: SyncRunSource;

  @Column({
    type: "enum",
    enum: SYNC_RUN_STATUSES,
    enumName: "sync_run_status_enum",
    default: "pending",
  })
  status!: SyncRunStatus;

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
