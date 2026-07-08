// `DutyRosterEntry`（值班/活动人力排班记录）实体 — 支撑《接口》§3.9
// `POST /schedule/duty-roster`/`GET /schedule/duty-roster`（PRD §4.11"基于无
// 课表的智能排班"）。
//
// 文档缺口说明（侦察段核实，参照《手册》第一步"文档点名但现实中找不到的
// 条目"处理原则）：`docs/04-数据模型.md` 全文（§0-§19）未列出本域任何实体
// ——§1"实体总览"表未收录排班域一行，§17.1 飞书同步方向总表也未提及本表。
// 本文件是本任务侦察段确认的唯一缺口，按《任务卡》T26 已给出的《接口》§3.9
// 端点契约（body/query 字段）与 PRD §4.11 原文反推最小必要字段，不新增契约
// 之外的能力；命名与既有实体手法保持一致（`TimetableSlot`/`BorrowRecord`
// 同构：单条记录=某成员某时段的一次占用事实）。
//
// 字段设计依据：
// - `periodStart`/`periodEnd`：`POST /schedule/duty-roster` body 字段原样
//   落地为查询范围（《接口》§3.9 行1）。
// - `memberId`+`startAt`/`endAt`：智能排班生成结果的最小单位——一名成员在
//   一段具体时间内被排入值班/活动人力（不是"周几"抽象模板，因为值班表面向
//   具体活动/值班周期而非固定每周循环，PRD §4.11"值班表、活动人力排布"）。
// - `requiresManualReview`：《接口》§3.9 行1"异常测试要点"——存在
//   `unconfirmed` 课表参与排班时，结果携带"需人工二次核实"提示，落地为
//   持久化标记而非仅响应体临时字段，供 `GET /schedule/duty-roster` 后续
//   查询同样能看到该提示（不因排班动作已完成就丢失该信号）。
// - `generatedByMemberId`：发起排班的部长以上角色（审计可追溯，同
//   `BorrowRecord.approvedByMemberId` 类似"操作人可追溯"设计精神）。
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
import { Member } from "../../org/entities/member.entity";

@Entity("duty_roster_entries")
@Index("idx_duty_roster_entries_member_window", ["memberId", "startAt", "endAt"])
@Index("idx_duty_roster_entries_period", ["periodStart", "periodEnd"])
@Check("chk_duty_roster_entries_end_after_start", `"endAt" > "startAt"`)
export class DutyRosterEntry {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  /** 本次排班批次的查询范围起止（《接口》§3.9 行1 body `periodStart`/`periodEnd`），批次内多条记录共享同一对值。 */
  @Column({ type: "timestamptz" })
  periodStart!: Date;

  @Column({ type: "timestamptz" })
  periodEnd!: Date;

  @Column({ type: "uuid" })
  memberId!: string;

  @ManyToOne(() => Member, { onDelete: "CASCADE" })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  /** 本条排班段的具体起止时间（精确到小时，PRD §4.11"自动规避课程冲突到小时"）。 */
  @Column({ type: "timestamptz" })
  startAt!: Date;

  @Column({ type: "timestamptz" })
  endAt!: Date;

  /**
   * 《接口》§3.9 行1 判据：本条排班段的时段与该成员任一 `unconfirmed`
   * （`TimetableSubmission.confirmStatus != 'confirmed'`）课表时段存在重叠时
   * 为 `true`，需人工二次核实，不作为唯一冲突判断依据（不阻断生成，仅标注）。
   */
  @Column({ type: "boolean", default: false })
  requiresManualReview!: boolean;

  @Column({ type: "uuid" })
  generatedByMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "generatedByMemberId" })
  generatedByMember!: Member;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
