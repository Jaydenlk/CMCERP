import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from "typeorm";
import { TaskSyncBinding } from "./task-sync-binding.entity";
import { SyncRun } from "./sync-run.entity";
import { SyncBatch } from "./sync-batch.entity";

export type SyncIncidentType = "conflict" | "permission_denied" | "missing_document" | "missing_bitable_record" | "external_failure" | "system_failure";
export const SYNC_INCIDENT_TYPES: readonly SyncIncidentType[] = ["conflict", "permission_denied", "missing_document", "missing_bitable_record", "external_failure", "system_failure"];
export type SyncIncidentSeverity = "warning" | "critical";
export const SYNC_INCIDENT_SEVERITIES: readonly SyncIncidentSeverity[] = ["warning", "critical"];
export type SyncIncidentStatus = "open" | "recovered" | "resolved";
export const SYNC_INCIDENT_STATUSES: readonly SyncIncidentStatus[] = ["open", "recovered", "resolved"];

@Entity("sync_incidents")
@Check("chk_sync_incident_seen_order", '"lastSeenAt" >= "firstSeenAt"')
@Check("chk_sync_incident_recovered_time", `("status" = 'recovered' AND "recoveredAt" IS NOT NULL) OR ("status" <> 'recovered' AND "recoveredAt" IS NULL)`)
@Index("uq_sync_incidents_incident_key", ["incidentKey"], { unique: true })
@Index("idx_sync_incidents_status_last_seen", ["status", "lastSeenAt"])
export class SyncIncident {
  @PrimaryGeneratedColumn("uuid") id!: string;
  @Column({ type: "varchar", length: 255 }) incidentKey!: string;
  @Column({ type: "enum", enum: SYNC_INCIDENT_TYPES, enumName: "sync_incident_type_enum" }) type!: SyncIncidentType;
  @Column({ type: "enum", enum: SYNC_INCIDENT_SEVERITIES, enumName: "sync_incident_severity_enum" }) severity!: SyncIncidentSeverity;
  @Column({ type: "enum", enum: SYNC_INCIDENT_STATUSES, enumName: "sync_incident_status_enum", default: "open" }) status!: SyncIncidentStatus;
  @Column({ type: "uuid", nullable: true }) bindingId!: string | null;
  @ManyToOne(() => TaskSyncBinding, { onDelete: "RESTRICT", nullable: true }) @JoinColumn({ name: "bindingId", foreignKeyConstraintName: "FK_sync_incidents_bindingId" }) binding!: TaskSyncBinding | null;
  @Column({ type: "uuid", nullable: true }) runId!: string | null;
  @ManyToOne(() => SyncRun, { onDelete: "RESTRICT", nullable: true }) @JoinColumn({ name: "runId", foreignKeyConstraintName: "FK_sync_incidents_runId" }) run!: SyncRun | null;
  @Column({ type: "uuid", nullable: true }) batchId!: string | null;
  @ManyToOne(() => SyncBatch, { onDelete: "RESTRICT", nullable: true }) @JoinColumn({ name: "batchId", foreignKeyConstraintName: "FK_sync_incidents_batchId" }) batch!: SyncBatch | null;
  @Column({ type: "varchar", length: 255, nullable: true }) fieldName!: string | null;
  @Column({ type: "uuid", array: true, default: "{}" }) affectedMemberIds!: string[];
  @Column({ type: "uuid", array: true, default: "{}" }) editorMemberIds!: string[];
  @Column({ type: "timestamptz", default: () => "now()" }) firstSeenAt!: Date;
  @Column({ type: "timestamptz", default: () => "now()" }) lastSeenAt!: Date;
  @Column({ type: "timestamptz", nullable: true }) recoveredAt!: Date | null;
  @Column({ type: "varchar", length: 500 }) summary!: string;
  @CreateDateColumn({ type: "timestamptz" }) createdAt!: Date;
  @UpdateDateColumn({ type: "timestamptz" }) updatedAt!: Date;
}
