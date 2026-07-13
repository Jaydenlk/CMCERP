import { Check, Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { SyncConflict } from "./sync-conflict.entity";
import type { JsonValue } from "./sync-snapshot.entity";

export type SyncConflictDecision = "choose_source" | "manual";
export const SYNC_CONFLICT_DECISIONS: readonly SyncConflictDecision[] = ["choose_source", "manual"];
export type SyncConflictChosenSource = "erp" | "document" | "bitable";
export const SYNC_CONFLICT_CHOSEN_SOURCES: readonly SyncConflictChosenSource[] = ["erp", "document", "bitable"];

@Entity("sync_conflict_resolutions")
@Check("chk_sync_conflict_resolution_decision_source", `("decision" = 'manual' AND "chosenSource" IS NULL) OR ("decision" = 'choose_source' AND "chosenSource" IS NOT NULL)`)
@Index("uq_sync_conflict_resolutions_conflict", ["conflictId"], { unique: true })
export class SyncConflictResolution {
  @PrimaryGeneratedColumn("uuid") id!: string;
  @Column({ type: "uuid" }) conflictId!: string;
  @ManyToOne(() => SyncConflict, { onDelete: "RESTRICT" }) @JoinColumn({ name: "conflictId", foreignKeyConstraintName: "FK_sync_conflict_resolutions_conflictId" }) conflict!: SyncConflict;
  @Column({ type: "enum", enum: SYNC_CONFLICT_DECISIONS, enumName: "sync_conflict_resolution_decision_enum" }) decision!: SyncConflictDecision;
  @Column({ type: "enum", enum: SYNC_CONFLICT_CHOSEN_SOURCES, enumName: "sync_conflict_resolution_chosen_source_enum", nullable: true }) chosenSource!: SyncConflictChosenSource | null;
  @Column({ type: "jsonb" }) readonly resolvedValue!: JsonValue;
  @Column({ type: "uuid" }) resolvedByMemberId!: string;
  @ManyToOne(() => Member, { onDelete: "RESTRICT" }) @JoinColumn({ name: "resolvedByMemberId", foreignKeyConstraintName: "FK_sync_conflict_resolutions_resolvedByMemberId" }) resolvedByMember!: Member;
  @Column({ type: "timestamptz", default: () => "now()" }) resolvedAt!: Date;
}
