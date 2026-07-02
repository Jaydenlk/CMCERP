// 手写/精简迁移 — `invite_codes` + `invite_code_usage_records` 两表建表
// （《数据模型》§12.2/§12.3），供 T03 auth 模块邀请码注册流程使用；
// T39（recruitment 域）直接复用本表结构，不重复建表。
//
// 《行为纪律》§7第3条要求：本文件由 `typeorm migration:generate`（对照本地
// 一次性 postgres:15 容器、已应用 T02 `1783017021716-create-org-timetable`
// 迁移后的库 vs. 本任务两个新增 entity）自动生成初稿后，经人工逐行审查并
// 精简/修正，过程记录如下：
//
// 1. 【修正】原始产物两处主键默认值均为 `DEFAULT uuid_generate_v4()`
//    （依赖 `uuid-ossp` 扩展，本迁移未显式包含 `CREATE EXTENSION`，在从未
//    预装该扩展的全新数据库上会在插入时报错）。审查后改为 Postgres 13+
//    内置的 `gen_random_uuid()`，与 T02 迁移保持一致的零扩展依赖策略。
// 2. 【核对，未改动】字段逐一核对《数据模型》§12.2/§12.3 字段表，未发现
//    自动生成 SQL 包含文档未登记的字段/表。
// 3. 【核对，未改动】索引：`invite_codes`（`codeValue` 唯一、`status` 单列、
//    `(status, expiresAt)` 复合，对齐 §12.2"索引要点"）、
//    `invite_code_usage_records`（`(inviteCodeId, usedByMemberId)` 唯一复合，
//    对齐 §12.3"索引要点"）。
// 4. 【核对，未改动】外键：`invite_codes.createdByMemberId` → `members.id`
//    （`ON DELETE RESTRICT`，创建人为部长/管理员，禁止级联删除邀请码历史）；
//    `invite_code_usage_records.inviteCodeId` → `invite_codes.id`（CASCADE，
//    邀请码若被删除则使用记录一并清理）；
//    `invite_code_usage_records.usedByMemberId` → `members.id`（CASCADE，
//    与 T02 全部 `memberId` 外键一致的防孤儿行默认策略）。
// 5. 【核对，未改动】约束：`codeType='single_use'` 时 `maxUses` 恒为 1、
//    `status='revoked'` 时 `revokedAt` 必填——审查后判定为跨字段条件必填
//    规则，属服务层校验职责（`auth.service.ts`），不在本迁移引入额外 CHECK，
//    与 T02 迁移对同类跨字段规则的处理方式一致。
// 6. 【真实验证】已在本地一次性 postgres:15 容器（`t03-verify-pg`，用法见
//    `apps/api/scripts/migrate.js`）上真实执行 `up()`（`CREATE TYPE`/
//    `CREATE TABLE`/`CREATE INDEX`/`ALTER TABLE ADD CONSTRAINT` 全部成功）
//    与 `down()`（按依赖反序全部回滚，`\dt`/`\dT` 确认表与枚举类型已清空），
//    非仅静态审阅；验证记录见任务交付报告"migration 基础设施补齐证据"一节。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateInviteCode1783025211867 implements MigrationInterface {
  name = "CreateInviteCode1783025211867";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."invite_code_type_enum" AS ENUM('single_use', 'batch')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."invite_code_status_enum" AS ENUM('active', 'exhausted', 'expired', 'revoked')`,
    );
    await queryRunner.query(
      `CREATE TABLE "invite_codes" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "codeValue" character varying(64) NOT NULL, "codeType" "public"."invite_code_type_enum" NOT NULL, "maxUses" integer NOT NULL, "usedCount" integer NOT NULL DEFAULT '0', "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL, "createdByMemberId" uuid NOT NULL, "status" "public"."invite_code_status_enum" NOT NULL DEFAULT 'active', "revokedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_ad6936f7c1cf859f83318dbeb83" UNIQUE ("codeValue"), CONSTRAINT "PK_6c0ede25edb23ae63c935138e33" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_invite_codes_value" ON "invite_codes" ("codeValue") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_invite_codes_status" ON "invite_codes" ("status") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_invite_codes_status_expires" ON "invite_codes" ("status", "expiresAt") `,
    );
    await queryRunner.query(
      `CREATE TABLE "invite_code_usage_records" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "inviteCodeId" uuid NOT NULL, "usedByMemberId" uuid NOT NULL, "usedAt" TIMESTAMP WITH TIME ZONE NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_b7a500b3baa58f1cd5baf7a1554" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_invite_code_usage_unique" ON "invite_code_usage_records" ("inviteCodeId", "usedByMemberId") `,
    );
    await queryRunner.query(
      `ALTER TABLE "invite_codes" ADD CONSTRAINT "FK_2d5c0a5cbd1232580170d031511" FOREIGN KEY ("createdByMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "invite_code_usage_records" ADD CONSTRAINT "FK_4ec0a74ac50ff7ca1729fdde347" FOREIGN KEY ("inviteCodeId") REFERENCES "invite_codes"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "invite_code_usage_records" ADD CONSTRAINT "FK_6737df206d410a9be043452c2fe" FOREIGN KEY ("usedByMemberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "invite_code_usage_records" DROP CONSTRAINT "FK_6737df206d410a9be043452c2fe"`,
    );
    await queryRunner.query(
      `ALTER TABLE "invite_code_usage_records" DROP CONSTRAINT "FK_4ec0a74ac50ff7ca1729fdde347"`,
    );
    await queryRunner.query(
      `ALTER TABLE "invite_codes" DROP CONSTRAINT "FK_2d5c0a5cbd1232580170d031511"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_invite_code_usage_unique"`,
    );
    await queryRunner.query(`DROP TABLE "invite_code_usage_records"`);
    await queryRunner.query(
      `DROP INDEX "public"."idx_invite_codes_status_expires"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_invite_codes_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_invite_codes_value"`);
    await queryRunner.query(`DROP TABLE "invite_codes"`);
    await queryRunner.query(`DROP TYPE "public"."invite_code_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."invite_code_type_enum"`);
  }
}
