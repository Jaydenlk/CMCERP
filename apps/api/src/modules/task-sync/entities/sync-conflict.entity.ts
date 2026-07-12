import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from "typeorm";
import { Task } from "../../task/entities/task.entity";
import { JsonValue } from "./sync-outbox.entity";
import { SyncRun } from "./sync-run.entity";
import { TaskSyncBinding } from "./task-sync-binding.entity";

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
  taskId!: string;

  @ManyToOne(() => Task, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "taskId" })
  task!: Task;

  @Column({ type: "uuid" })
  runId!: string;

  @ManyToOne(() => SyncRun, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "runId" })
  run!: SyncRun;

  @Column({ type: "varchar", length: 255 })
  fieldName!: string;

  @Column({ type: "jsonb", nullable: true })
  readonly erpValue!: JsonValue | null;

  @Column({ type: "jsonb", nullable: true })
  readonly documentValue!: JsonValue | null;

  @Column({ type: "jsonb", nullable: true })
  readonly bitableValue!: JsonValue | null;

  @Column({ type: "int" })
  erpVersion!: number;

  @Column({ type: "int" })
  documentVersion!: number;

  @Column({ type: "int" })
  bitableVersion!: number;

  @CreateDateColumn({ type: "timestamptz" })
  detectedAt!: Date;
}
