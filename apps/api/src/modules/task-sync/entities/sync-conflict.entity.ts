import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from "typeorm";
import { SyncRun } from "./sync-run.entity";
import { TaskSyncBinding } from "./task-sync-binding.entity";

export type SyncConflictPrimitive = boolean | number | string | null;
export type SyncConflictValue =
  | SyncConflictPrimitive
  | { readonly [key: string]: SyncConflictValue }
  | readonly SyncConflictValue[];

@Entity("sync_conflicts")
@Check(
  "chk_sync_conflict_versions_nonnegative",
  '"erpVersion" >= 0 AND "documentVersion" >= 0 AND "bitableVersion" >= 0',
)
@Index(
  "uq_sync_conflicts_incident",
  ["bindingId", "fieldName", "erpVersion", "documentVersion", "bitableVersion"],
  { unique: true },
)
@Index("idx_sync_conflicts_binding_detected", ["bindingId", "detectedAt"])
export class SyncConflict {
  @PrimaryGeneratedColumn("uuid")
  readonly id!: string;

  @Column({ type: "uuid" })
  readonly bindingId!: string;

  @ManyToOne(() => TaskSyncBinding, { onDelete: "RESTRICT" })
  @JoinColumn({
    name: "bindingId",
    foreignKeyConstraintName: "FK_sync_conflicts_bindingId",
  })
  binding!: TaskSyncBinding;

  @Column({ type: "uuid" })
  readonly runId!: string;

  @ManyToOne(() => SyncRun, { onDelete: "RESTRICT" })
  @JoinColumn([
    {
      name: "runId",
      referencedColumnName: "id",
      foreignKeyConstraintName: "FK_sync_conflicts_run_binding",
    },
    { name: "bindingId", referencedColumnName: "bindingId" },
  ])
  run!: SyncRun;

  @Column({ type: "varchar", length: 255 })
  readonly fieldName!: string;

  @Column({ type: "jsonb", nullable: true })
  readonly erpValue!: SyncConflictValue | null;

  @Column({ type: "jsonb", nullable: true })
  readonly documentValue!: SyncConflictValue | null;

  @Column({ type: "jsonb", nullable: true })
  readonly bitableValue!: SyncConflictValue | null;

  @Column({ type: "int" })
  readonly erpVersion!: number;

  @Column({ type: "int" })
  readonly documentVersion!: number;

  @Column({ type: "int" })
  readonly bitableVersion!: number;

  @CreateDateColumn({ type: "timestamptz" })
  readonly detectedAt!: Date;
}
