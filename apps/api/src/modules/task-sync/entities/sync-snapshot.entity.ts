import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from "typeorm";
import { TaskSyncBinding } from "./task-sync-binding.entity";

export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };
export interface NormalizedFields { readonly schemaVersion: 1; readonly fields: Readonly<Record<string, JsonValue>>; }

@Entity("sync_snapshots")
@Check("chk_sync_snapshot_generation_positive", '"generation" > 0')
@Check("chk_sync_snapshot_versions_nonnegative", '"erpVersion" >= 0 AND "documentRevision" >= 0')
@Check("chk_sync_snapshot_document_body_pair", '("documentBodySnapshot" IS NULL) = ("bodySha256" IS NULL)')
@Check("chk_sync_snapshot_normalized_fields_shape", `jsonb_typeof("normalizedFields") = 'object' AND "normalizedFields"->>'schemaVersion' = '1' AND jsonb_typeof("normalizedFields"->'fields') = 'object'`)
@Check("chk_sync_snapshot_hashes_sha256", '("bodySha256" IS NULL OR "bodySha256" ~ \'^[0-9a-f]{64}$\') AND "bitableFingerprint" ~ \'^[0-9a-f]{64}$\'')
@Index("uq_sync_snapshots_binding_generation", ["bindingId", "generation"], { unique: true })
@Index("uq_sync_snapshots_identity", ["id", "bindingId", "generation"], { unique: true })
export class SyncSnapshot {
  @PrimaryGeneratedColumn("uuid") id!: string;
  @Column({ type: "uuid" }) bindingId!: string;
  @ManyToOne(() => TaskSyncBinding, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "bindingId", foreignKeyConstraintName: "FK_sync_snapshots_bindingId" }) binding!: TaskSyncBinding;
  @Column({ type: "int" }) generation!: number;
  @Column({ type: "jsonb" }) readonly normalizedFields!: NormalizedFields;
  @Column({ type: "text", nullable: true }) documentBodySnapshot!: string | null;
  @Column({ type: "varchar", length: 64, nullable: true }) bodySha256!: string | null;
  @Column({ type: "int" }) erpVersion!: number;
  @Column({ type: "int" }) documentRevision!: number;
  @Column({ type: "varchar", length: 64 }) bitableFingerprint!: string;
  @CreateDateColumn({ type: "timestamptz" }) createdAt!: Date;
}
