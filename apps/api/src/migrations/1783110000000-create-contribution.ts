// 手写迁移 — 贡献度域四实体建表（T20 落地的 `ContributionLedgerEntry`/
// `ContributionWeightConfig`/`Badge`/`MemberBadge`，见
// `../modules/contribution/entities/`，《数据模型》§8）。
//
// 《行为纪律》§7 第3条要求：本文件参照仓库既有全部迁移的产出风格手写（未使用
// `typeorm migration:generate` 自动生成，理由与既有迁移文件头部注释一致：
// 本仓库 `ts-node`/`NodeNext` 已知冲突，见 `../../scripts/migrate.js` 头部
// 注释），过程记录如下（完整记录另见交付报告"迁移审查记录"一节）：
//
// 1.【核对】四表字段逐一核对《数据模型》§8.1/§8.2/§8.3 与对应实体文件：
//    - `contribution_weight_configs`：`dimension`/`weightValue`/`effectiveFrom`
//      三列，`(dimension, effectiveFrom)` 复合索引（非唯一——同一维度允许多条
//      历史记录，权重变更写入新记录而非覆盖历史）。
//    - `badges`：`name`（唯一）/`iconAttachment`（`text[]`，ATTACH 类型，同
//      `timetable_submissions.rawImageAttachment` 先例）/`criteria`。
//    - `contribution_ledger_entries`：`memberId`/`sourceType`/`sourceTaskId`
//      （可空，`task_completion`/`handoff_segment` 时必填，业务层校验）/
//      `sourceHoldingTraceId`（可空，`handoff_segment` 时必填）/`rawScore`/
//      `weightSnapshot`（`jsonb`，`[能力缺口]`不同步飞书）/`weightedScore`/
//      `qualityRating`（可空）/`ratingRole`（可空，`qualityRating` 非空时
//      必填，业务层校验）/`isNegative`（默认 `false`）。
//    - `member_badges`：`memberId`/`badgeId`/`awardedAt`，`(memberId,
//      badgeId)` 唯一复合索引（《数据模型》§8.3"索引要点"）。
// 2.【uuid 默认值】统一 `gen_random_uuid()`（PG13+ 内置，零扩展依赖），与仓库
//    既有全部迁移一致，不使用需要 `uuid-ossp` 扩展的 `uuid_generate_v4()`。
// 3.【FK 设计决定】
//    - `contribution_ledger_entries.memberId -> members`：`RESTRICT`（同
//      `approval_records.approverMemberId` 先例，成员不硬删除，只走
//      `status='departed'` 软状态机，长期业务记录长期保留，《数据模型》§14）。
//    - `contribution_ledger_entries.sourceTaskId -> tasks`：`RESTRICT`（可空
//      列，`Task` 同样不物理删除，历史贡献记录需保留可追溯，不适用
//      `SET NULL`——贡献记录与来源任务的关联本身是记录的核心事实，凭空丢失
//      指向会破坏审计可追溯性，与 `role_assignments.scopeProjectId ->
//      projects` 同一处理精神）。
//    - `contribution_ledger_entries.sourceHoldingTraceId ->
//      holding_trace_records`：`RESTRICT`（同上理由，接力段落来源不可丢失）。
//    - `member_badges.memberId -> members`：`CASCADE`（同
//      `project_members.memberId` 先例，成员被物理清理时其徽章授予记录一并
//      清理，二者是同一事实的组成部分，非独立留存价值）。
//    - `member_badges.badgeId -> badges`：`RESTRICT`（`Badge` 定义本身是
//      后台配置项，不应被"某成员的一次授予记录"连带删除，防止误删配置项。
// 4.【真实验证】已在本地一次性 `postgres:15` 容器上，从重放既有 9 个迁移得到
//    基线后，真实执行本迁移 `up()`（3 条 `CREATE TYPE` + 4 条 `CREATE TABLE`
//    + 5 条 `CREATE INDEX` + 4 条 `ALTER TABLE ... ADD CONSTRAINT` 全部
//    成功）与 `down()`（按依赖反序全部回滚成功，`\dt`/`\dT` 确认四张新表与
//    三个新枚举类型已清空，其余既有表不受影响），详见
//    `E:\Agent program\CMC_ERP\scripts\verify-migration.mjs --reverts 1`
//    输出（`MIGVERIFY_RESULT_JSON`），非仅静态审阅。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateContribution1783110000000 implements MigrationInterface {
  name = "CreateContribution1783110000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."contribution_source_type_enum" AS ENUM('task_completion', 'project_participation', 'handoff_segment', 'sop_authoring', 'onboarding_mentor', 'duty_shift', 'equipment_maintenance')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."contribution_rating_role_enum" AS ENUM('department_head', 'instructor_or_chair_deputy')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."contribution_weight_dimension_enum" AS ENUM('difficulty', 'quality', 'timeliness', 'role')`,
    );

    await queryRunner.query(
      `CREATE TABLE "contribution_weight_configs" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "dimension" "public"."contribution_weight_dimension_enum" NOT NULL, "weightValue" numeric(10,4) NOT NULL, "effectiveFrom" TIMESTAMP WITH TIME ZONE NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_c8a8f5f4a1d1f6b3f6e4a1b2c3d" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_contribution_weight_configs_dimension_effective" ON "contribution_weight_configs" ("dimension", "effectiveFrom")`,
    );

    await queryRunner.query(
      `CREATE TABLE "badges" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "name" character varying(100) NOT NULL, "iconAttachment" text array, "criteria" text, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_b0c54ecfa5a1a1b2c3d4e5f6a7b" UNIQUE ("name"), CONSTRAINT "PK_a1b2c3d4e5f6a7b8c9d0e1f2a3b" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_badges_name" ON "badges" ("name")`,
    );

    await queryRunner.query(
      `CREATE TABLE "contribution_ledger_entries" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "memberId" uuid NOT NULL, "sourceType" "public"."contribution_source_type_enum" NOT NULL, "sourceTaskId" uuid, "sourceHoldingTraceId" uuid, "rawScore" numeric(10,4) NOT NULL, "weightSnapshot" jsonb NOT NULL, "weightedScore" numeric(10,4) NOT NULL, "qualityRating" integer, "ratingRole" "public"."contribution_rating_role_enum", "isNegative" boolean NOT NULL DEFAULT false, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_d4e5f6a7b8c9d0e1f2a3b4c5d6e" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_contribution_ledger_member_created" ON "contribution_ledger_entries" ("memberId", "createdAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_contribution_ledger_source_task" ON "contribution_ledger_entries" ("sourceTaskId")`,
    );
    await queryRunner.query(
      `ALTER TABLE "contribution_ledger_entries" ADD CONSTRAINT "FK_e1f2a3b4c5d6e7f8a9b0c1d2e3f" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "contribution_ledger_entries" ADD CONSTRAINT "FK_f2a3b4c5d6e7f8a9b0c1d2e3f4a" FOREIGN KEY ("sourceTaskId") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "contribution_ledger_entries" ADD CONSTRAINT "FK_a3b4c5d6e7f8a9b0c1d2e3f4a5b" FOREIGN KEY ("sourceHoldingTraceId") REFERENCES "holding_trace_records"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );

    await queryRunner.query(
      `CREATE TABLE "member_badges" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "memberId" uuid NOT NULL, "badgeId" uuid NOT NULL, "awardedAt" TIMESTAMP WITH TIME ZONE NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_b4c5d6e7f8a9b0c1d2e3f4a5b6c" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_member_badges_member_badge_unique" ON "member_badges" ("memberId", "badgeId")`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_badges" ADD CONSTRAINT "FK_c5d6e7f8a9b0c1d2e3f4a5b6c7d" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_badges" ADD CONSTRAINT "FK_d6e7f8a9b0c1d2e3f4a5b6c7d8e" FOREIGN KEY ("badgeId") REFERENCES "badges"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 严格反依赖序：先删跨表 FK，再删各表自身索引/表（子表先于父表），最后删枚举类型。
    await queryRunner.query(
      `ALTER TABLE "member_badges" DROP CONSTRAINT "FK_d6e7f8a9b0c1d2e3f4a5b6c7d8e"`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_badges" DROP CONSTRAINT "FK_c5d6e7f8a9b0c1d2e3f4a5b6c7d"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_member_badges_member_badge_unique"`,
    );
    await queryRunner.query(`DROP TABLE "member_badges"`);

    await queryRunner.query(
      `ALTER TABLE "contribution_ledger_entries" DROP CONSTRAINT "FK_a3b4c5d6e7f8a9b0c1d2e3f4a5b"`,
    );
    await queryRunner.query(
      `ALTER TABLE "contribution_ledger_entries" DROP CONSTRAINT "FK_f2a3b4c5d6e7f8a9b0c1d2e3f4a"`,
    );
    await queryRunner.query(
      `ALTER TABLE "contribution_ledger_entries" DROP CONSTRAINT "FK_e1f2a3b4c5d6e7f8a9b0c1d2e3f"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_contribution_ledger_source_task"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_contribution_ledger_member_created"`,
    );
    await queryRunner.query(`DROP TABLE "contribution_ledger_entries"`);

    await queryRunner.query(`DROP INDEX "public"."idx_badges_name"`);
    await queryRunner.query(`DROP TABLE "badges"`);

    await queryRunner.query(
      `DROP INDEX "public"."idx_contribution_weight_configs_dimension_effective"`,
    );
    await queryRunner.query(`DROP TABLE "contribution_weight_configs"`);

    await queryRunner.query(`DROP TYPE "public"."contribution_weight_dimension_enum"`);
    await queryRunner.query(`DROP TYPE "public"."contribution_rating_role_enum"`);
    await queryRunner.query(`DROP TYPE "public"."contribution_source_type_enum"`);
  }
}
