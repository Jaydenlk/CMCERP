import {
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
@Index(
  "uq_sync_conflicts_incident",
  ["bindingId", "fieldName", "erpVersion", "documentVersion", "bitableVersion"],
  { unique: true },
)
@Index("idx_sync_conflicts_binding_detected", ["bindingId", "detectedAt"])
export class SyncConflict {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  bindingId!: string;

  @ManyToOne(() => TaskSyncBinding, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "bindingId" })
  binding!: TaskSyncBinding;

  @Column({ type: "uuid" })
  runId!: string;

  @ManyToOne(() => SyncRun, { onDelete: "RESTRICT" })
  @JoinColumn([
    { name: "runId", referencedColumnName: "id" },
    { name: "bindingId", referencedColumnName: "bindingId" },
  ])
  run!: SyncRun;

  @Column({ type: "varchar", length: 255 })
  fieldName!: string;

  @Column({ type: "jsonb", nullable: true })
  readonly erpValue!: SyncConflictValue | null;

  @Column({ type: "jsonb", nullable: true })
  readonly documentValue!: SyncConflictValue | null;

  @Column({ type: "jsonb", nullable: true })
  readonly bitableValue!: SyncConflictValue | null;

  @Column({ type: "int" })
  erpVersion!: number;

  @Column({ type: "int" })
  documentVersion!: number;

  @Column({ type: "int" })
  bitableVersion!: number;

  @CreateDateColumn({ type: "timestamptz" })
  detectedAt!: Date;
}
