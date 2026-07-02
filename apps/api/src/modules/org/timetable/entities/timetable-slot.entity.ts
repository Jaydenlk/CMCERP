// `TimetableSlot`（课表时段，精确到小时）实体 — 《数据模型》§3.1。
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
import { TimetableSubmission } from "./timetable-submission.entity";

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type TimetableBusyType = "class" | "unavailable_other";

@Entity("timetable_slots")
@Index("idx_timetable_slots_conflict_lookup", [
  "memberId",
  "weekday",
  "startHour",
  "endHour",
])
@Check("chk_timetable_slots_start_hour_range", `"startHour" >= 0 AND "startHour" <= 23`)
@Check("chk_timetable_slots_end_hour_range", `"endHour" >= 1 AND "endHour" <= 24`)
@Check("chk_timetable_slots_end_after_start", `"endHour" > "startHour"`)
export class TimetableSlot {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  memberId!: string;

  @ManyToOne(() => Member, (member) => member.timetableSlots, {
    onDelete: "CASCADE",
  })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  @Column({ type: "uuid" })
  submissionId!: string;

  @ManyToOne(() => TimetableSubmission, (submission) => submission.slots, {
    onDelete: "CASCADE",
  })
  @JoinColumn({ name: "submissionId" })
  submission!: TimetableSubmission;

  @Column({
    type: "enum",
    enum: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
    enumName: "timetable_weekday_enum",
  })
  weekday!: Weekday;

  /** 0-23 */
  @Column({ type: "smallint" })
  startHour!: number;

  /** 1-24，且大于 `startHour` */
  @Column({ type: "smallint" })
  endHour!: number;

  @Column({
    type: "enum",
    enum: ["class", "unavailable_other"],
    enumName: "timetable_busy_type_enum",
  })
  busyType!: TimetableBusyType;

  @Column({ type: "varchar", length: 100, nullable: true })
  label!: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
