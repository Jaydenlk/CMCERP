// `AvailabilityOverride`（临时状态叠加）实体 — 《数据模型》§3.3。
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
import { Member } from "../../entities/member.entity";

export type AvailabilityOverrideType =
  | "leave"
  | "ad_hoc_schedule_change"
  | "task_occupied";

@Entity("availability_overrides")
@Index("idx_availability_overrides_lookup", ["memberId", "startAt", "endAt"])
@Check("chk_availability_overrides_end_after_start", `"endAt" > "startAt"`)
export class AvailabilityOverride {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  memberId!: string;

  @ManyToOne(() => Member, { onDelete: "CASCADE" })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  @Column({
    type: "enum",
    enum: ["leave", "ad_hoc_schedule_change", "task_occupied"],
    enumName: "availability_override_type_enum",
  })
  overrideType!: AvailabilityOverrideType;

  @Column({ type: "timestamptz" })
  startAt!: Date;

  @Column({ type: "timestamptz" })
  endAt!: Date;

  /**
   * `overrideType='task_occupied'` 时必填，由系统自动写入（非人工录入）。
   * `Task` 实体属于 T11 范围，尚未建立，本任务暂以裸 `uuid` 列落地，
   * 待 T11 落地 `Task` 实体后由该任务补充 `@ManyToOne` 关系。
   */
  @Column({ type: "uuid", nullable: true })
  sourceTaskId!: string | null;

  @Column({ type: "varchar", length: 200, nullable: true })
  note!: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
