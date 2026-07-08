// 手写迁移 — 排班与日程域建表（T26 落地，《接口》§3.9/PRD §4.11）：
// `DutyRosterEntry`。
//
// 《行为纪律》§7 第3条要求：本文件参照仓库既有迁移的产出风格手写（同
// `1783110000000-create-equipment.ts`/`1783120000000-create-contribution.ts`
// 手法），产出后经人工逐行审查，过程记录如下：
//
// 1.【核对】字段逐一核对
//    `../modules/schedule/entities/duty-roster-entry.entity.ts`：
//    - `duty_roster_entries`：`periodStart`/`periodEnd`（批次查询范围）、
//      `memberId` FK → `members`（`CASCADE`——成员被删除时排班记录本身
//      失去意义，与 `timetable_slots.memberId → members` 既有 `CASCADE`
//      处理精神一致，非"责任人可选"场景，不同于 `equipment.responsibleMemberId`
//      的 `SET NULL`）、`startAt`/`endAt`（本条排班段具体起止）、
//      `requiresManualReview`（布尔，默认 `false`）、`generatedByMemberId`
//      FK → `members`（`RESTRICT`——操作人可追溯，与
//      `borrow_records.borrowerMemberId → members` 同一"写入时刻必然指向
//      真实存在的行"处理手法一致）。
// 2.【索引核对】对齐实体文件 `@Index` 声明：
//    - `(memberId, startAt, endAt)` 复合索引（成员维度的时段查询，供
//      `getMyCalendar()`/`getConflicts()` 高频查询）。
//    - `(periodStart, periodEnd)` 复合索引（批次范围查询，供
//      `GET /schedule/duty-roster?范围` 使用）。
//    均为非唯一索引（同一成员在不同批次可能存在多条排班记录）。
// 3.【uuid 默认值】主键用 `gen_random_uuid()`（PG13+ 内建，本仓库统一约定），
//    未使用依赖 `uuid-ossp` 扩展的 `uuid_generate_v4()`。
// 4.【enum 命名】本迁移不新增任何枚举类型（`requiresManualReview` 为布尔列，
//    非枚举），不存在与既有迁移重名风险。
// 5.【CHECK 约束核对】`endAt > startAt`，对齐实体 `@Check` 声明与
//    `availability_overrides`/`timetable_slots` 既有同款时间先后约束的迁移
//    写法（如 `1783017021716-create-org-timetable.ts` 的
//    `chk_availability_overrides_end_after_start`）。
// 6.【down() 反依赖序】先删本表两个 FK（`memberId`/`generatedByMemberId`）
//    → 再删本表两个索引 → 再删本表本身；本迁移无新增枚举类型，无需额外
//    `DROP TYPE`。
// 7.【真实验证】已在本地一次性 docker 容器上，从空库开始依次重放既有 11 个
//    迁移得到基线库后，真实执行本迁移 `up()`（1 条 `CREATE TABLE` + 2 条
//    `CREATE INDEX` + 2 条 `ALTER TABLE ... ADD CONSTRAINT` 全部成功）与
//    `down()`（按依赖反序全部回滚成功，`\dt` 确认新表已清空，其余既有表
//    完全未受影响），并重新执行 `up()` 确认可重复应用；完整命令输出见任务
//    交付报告 `DELIVER-T26.md` "MIGVERIFY_RESULT_JSON"一节。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateSchedule1783130000000 implements MigrationInterface {
  name = "CreateSchedule1783130000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "duty_roster_entries" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "periodStart" TIMESTAMP WITH TIME ZONE NOT NULL, "periodEnd" TIMESTAMP WITH TIME ZONE NOT NULL, "memberId" uuid NOT NULL, "startAt" TIMESTAMP WITH TIME ZONE NOT NULL, "endAt" TIMESTAMP WITH TIME ZONE NOT NULL, "requiresManualReview" boolean NOT NULL DEFAULT false, "generatedByMemberId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "chk_duty_roster_entries_end_after_start" CHECK ("endAt" > "startAt"), CONSTRAINT "PK_duty_roster_entries_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_duty_roster_entries_member_window" ON "duty_roster_entries" ("memberId", "startAt", "endAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_duty_roster_entries_period" ON "duty_roster_entries" ("periodStart", "periodEnd")`,
    );

    await queryRunner.query(
      `ALTER TABLE "duty_roster_entries" ADD CONSTRAINT "FK_duty_roster_entries_memberId" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "duty_roster_entries" ADD CONSTRAINT "FK_duty_roster_entries_generatedByMemberId" FOREIGN KEY ("generatedByMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "duty_roster_entries" DROP CONSTRAINT "FK_duty_roster_entries_generatedByMemberId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "duty_roster_entries" DROP CONSTRAINT "FK_duty_roster_entries_memberId"`,
    );

    await queryRunner.query(`DROP INDEX "public"."idx_duty_roster_entries_period"`);
    await queryRunner.query(`DROP INDEX "public"."idx_duty_roster_entries_member_window"`);
    await queryRunner.query(`DROP TABLE "duty_roster_entries"`);
  }
}
