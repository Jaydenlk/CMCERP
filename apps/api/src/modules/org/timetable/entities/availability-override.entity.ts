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
import { Task } from "../../../task/entities/task.entity";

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
   * T11 补充：`Task` 实体已在 `../../../task/entities/task.entity.ts` 落地，
   * 本列补充 `@ManyToOne` 关系与 FK（见
   * `apps/api/src/migrations/<T11 迁移>.ts` 的 `ALTER TABLE
   * "availability_overrides" ADD CONSTRAINT ... FOREIGN KEY ("sourceTaskId")
   * REFERENCES "tasks"("id")`，`ON DELETE SET NULL`：任务被删除时仅解除关联，
   * 不级联删除课表叠加记录，因为该记录仍描述"某时段成员不可用"这一事实，
   * 不因任务本身消失而失真）。
   */
  @Column({ type: "uuid", nullable: true })
  sourceTaskId!: string | null;

  @ManyToOne(() => Task, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "sourceTaskId" })
  sourceTask!: Task | null;

  @Column({ type: "varchar", length: 200, nullable: true })
  note!: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
