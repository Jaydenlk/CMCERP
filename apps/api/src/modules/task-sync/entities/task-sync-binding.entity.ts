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
import { Task } from "../../task/entities/task.entity";
import { SyncSnapshot } from "./sync-snapshot.entity";

export type TaskSyncBindingStatus = "active" | "conflicted" | "archived";

export const TASK_SYNC_BINDING_STATUSES: readonly TaskSyncBindingStatus[] = [
  "active",
  "conflicted",
  "archived",
];

@Entity("task_sync_bindings")
@Check(
  "chk_task_sync_binding_versions_nonnegative",
  '"erpVersion" >= 0 AND "documentVersion" >= 0 AND "bitableVersion" >= 0',
)
@Check(
  "chk_task_sync_binding_archive_time",
  `("status" = 'archived' AND "archivedAt" IS NOT NULL) OR ("status" <> 'archived' AND "archivedAt" IS NULL)`,
)
@Check("chk_task_sync_binding_snapshot_generation", '("currentGeneration" = 0 AND "currentSnapshotId" IS NULL) OR ("currentGeneration" > 0 AND "currentSnapshotId" IS NOT NULL)')
@Index("uq_task_sync_bindings_task", ["taskId"], { unique: true })
@Index("idx_task_sync_bindings_status", ["status"])
export class TaskSyncBinding {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  taskId!: string;

  @ManyToOne(() => Task, { onDelete: "RESTRICT" })
  @JoinColumn({
    name: "taskId",
    foreignKeyConstraintName: "FK_task_sync_bindings_taskId",
  })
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
    enum: TASK_SYNC_BINDING_STATUSES,
    enumName: "task_sync_binding_status_enum",
    default: "active",
  })
  status!: TaskSyncBindingStatus;

  @Column({ type: "timestamptz", nullable: true })
  archivedAt!: Date | null;

  @Column({ type: "uuid", nullable: true })
  currentSnapshotId!: string | null;

  @ManyToOne(() => SyncSnapshot, { onDelete: "RESTRICT", nullable: true })
  @JoinColumn([
    { name: "currentSnapshotId", referencedColumnName: "id", foreignKeyConstraintName: "FK_task_sync_bindings_currentSnapshotIdentity" },
    { name: "id", referencedColumnName: "bindingId" },
    { name: "currentGeneration", referencedColumnName: "generation" },
  ])
  currentSnapshot!: SyncSnapshot | null;

  @Column({ type: "int", default: 0 })
  currentGeneration!: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
