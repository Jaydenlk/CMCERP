// 手写迁移 — 委托会话建表（T48a 落地，docs/09-T48-代理式多方沟通-设计.md §3.1）：
// `delegations` 一张新表，K=1（本迁移文件数）。时间戳**预分配 1783200000000**
// （docs/09 §3.1 显式要求，避与 bot 表 `1783180000000-create-bot-tables.ts`
// 撞车；核对 `apps/api/src/migrations/` 现存文件，`1783180000000` 之后无更早
// 占用本时间戳的迁移，无碰撞）。
//
// 《行为纪律》§7 第3条要求：本文件手写（未采信 `migration:generate` 自动产物），
// 参照仓库既有迁移产出风格（同 `1783180000000-create-bot-tables.ts` 手法），
// 人工逐行审查记录如下：
//
// 1.【核对】字段逐一核对 `delegation.entity.ts`：
//    - `initiatorMemberId` FK → `members`（CASCADE）、`targetMemberId` FK →
//      `members`（CASCADE，nullable）、`purposeText`（text）、
//      `intentCategory`（枚举 `delegation_intent_category_enum`）、
//      `status`（枚举 `delegation_status_enum`，默认 `initiated`）、
//      `initiatorSessionId` FK → `conversation_sessions`（CASCADE）、
//      `targetSessionId` FK → `conversation_sessions`（CASCADE，nullable）、
//      `collectedContext`（jsonb，nullable）、`outcomeActionLogId` FK →
//      `bot_action_logs`（**SET NULL**，nullable，理由见实体文件头"关键决定 3"：
//      委托记录比单次动作日志更长期，不应级联删除）、`timeoutAt`
//      （timestamptz，NOT NULL）、`remindedAt`（timestamptz，nullable）、
//      `createdAt`/`updatedAt`（timestamptz，默认 now()）。
// 2.【索引核对】对齐实体文件 `@Index` 声明（docs/09 任务卡原文"便于超时扫描"）：
//    - `idx_delegations_initiator_member`（initiatorMemberId 单列）
//    - `idx_delegations_target_member`（targetMemberId 单列）
//    - `idx_delegations_status`（status 单列）
//    - `idx_delegations_timeout_at`（timeoutAt 单列，超时定时扫描核心索引）
// 3.【uuid 默认值】主键用 `gen_random_uuid()`（PG13+ 内建，本仓库统一约定），
//    未使用依赖 `uuid-ossp` 扩展的 `uuid_generate_v4()`（authoring-migrations
//    技能坑位1）。
// 4.【enum 重复核对】新增 2 个枚举类型：`delegation_intent_category_enum`
//    （值：meeting_scheduling/general_relay/other）、`delegation_status_enum`
//    （值：initiated/contacting_target/target_responded/
//    awaiting_initiator_confirm/executing/completed/target_unreachable/
//    timed_out/cancelled）。全文搜索现存 17 个迁移文件确认均无同名枚举类型，
//    不存在重复创建风险（authoring-migrations 技能坑位2）；`intentCategory`
//    与 `conversation_sessions.intentCategory`
//    （`conversation_intent_category_enum`）取值集合不同（不含
//    meeting_scheduling/general_relay），两者独立命名、独立类型，不复用。
// 5.【down() 反依赖序】`delegations` 是本迁移唯一新表，无子表依赖；down()
//    顺序：先删 3 条 FK 约束（无先后依赖，同批次可任意顺序，此处按
//    initiatorMemberId → targetMemberId → initiatorSessionId →
//    targetSessionId → outcomeActionLogId 与 up() 添加顺序逆序删除）、
//    再删 4 条索引、再删表本身，最后删 2 个枚举类型——严格镜像 up() 反序
//    （authoring-migrations 技能坑位3：FK/索引先于表，表先于枚举类型）。
// 6.【真实验证】迁移真验见任务交付报告 MIGVERIFY_RESULT_JSON 一节
//    （`verify-migration.mjs --reverts 1`：空库全量 up → down×1 → re-up）。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateDelegationTable1783200000000 implements MigrationInterface {
  name = "CreateDelegationTable1783200000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."delegation_intent_category_enum" AS ENUM('meeting_scheduling', 'general_relay', 'other')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."delegation_status_enum" AS ENUM('initiated', 'contacting_target', 'target_responded', 'awaiting_initiator_confirm', 'executing', 'completed', 'target_unreachable', 'timed_out', 'cancelled')`,
    );
    await queryRunner.query(
      `CREATE TABLE "delegations" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "initiatorMemberId" uuid NOT NULL, "targetMemberId" uuid, "purposeText" text NOT NULL, "intentCategory" "public"."delegation_intent_category_enum" NOT NULL, "status" "public"."delegation_status_enum" NOT NULL DEFAULT 'initiated', "initiatorSessionId" uuid NOT NULL, "targetSessionId" uuid, "collectedContext" jsonb, "outcomeActionLogId" uuid, "timeoutAt" TIMESTAMP WITH TIME ZONE NOT NULL, "remindedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_delegations_id" PRIMARY KEY ("id"))`,
    );

    await queryRunner.query(
      `CREATE INDEX "idx_delegations_initiator_member" ON "delegations" ("initiatorMemberId")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_delegations_target_member" ON "delegations" ("targetMemberId")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_delegations_status" ON "delegations" ("status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_delegations_timeout_at" ON "delegations" ("timeoutAt")`,
    );

    await queryRunner.query(
      `ALTER TABLE "delegations" ADD CONSTRAINT "FK_delegations_initiatorMemberId" FOREIGN KEY ("initiatorMemberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "delegations" ADD CONSTRAINT "FK_delegations_targetMemberId" FOREIGN KEY ("targetMemberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "delegations" ADD CONSTRAINT "FK_delegations_initiatorSessionId" FOREIGN KEY ("initiatorSessionId") REFERENCES "conversation_sessions"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "delegations" ADD CONSTRAINT "FK_delegations_targetSessionId" FOREIGN KEY ("targetSessionId") REFERENCES "conversation_sessions"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "delegations" ADD CONSTRAINT "FK_delegations_outcomeActionLogId" FOREIGN KEY ("outcomeActionLogId") REFERENCES "bot_action_logs"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // FK 约束先于表本身删除（逆序：与 up() 添加顺序相反）。
    await queryRunner.query(
      `ALTER TABLE "delegations" DROP CONSTRAINT "FK_delegations_outcomeActionLogId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "delegations" DROP CONSTRAINT "FK_delegations_targetSessionId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "delegations" DROP CONSTRAINT "FK_delegations_initiatorSessionId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "delegations" DROP CONSTRAINT "FK_delegations_targetMemberId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "delegations" DROP CONSTRAINT "FK_delegations_initiatorMemberId"`,
    );

    await queryRunner.query(`DROP INDEX "public"."idx_delegations_timeout_at"`);
    await queryRunner.query(`DROP INDEX "public"."idx_delegations_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_delegations_target_member"`);
    await queryRunner.query(`DROP INDEX "public"."idx_delegations_initiator_member"`);

    await queryRunner.query(`DROP TABLE "delegations"`);

    await queryRunner.query(`DROP TYPE "public"."delegation_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."delegation_intent_category_enum"`);
  }
}
