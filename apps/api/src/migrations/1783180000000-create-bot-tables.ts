// 手写迁移 — ChatBot 对话域建表（T28 落地，《数据模型》§10）：
// `conversation_sessions`/`conversation_messages`/`bot_action_logs` 三张
// 新表，K=1（本迁移文件数）。
//
// 《行为纪律》§7 第3条要求：本文件参照仓库既有迁移的产出风格手写（同
// `1783170000000-create-recruitment-application.ts`/
// `1783140000000-create-schedule.ts` 手法），产出后经人工逐行审查，过程
// 记录如下：
//
// 1.【核对】字段逐一核对三个实体文件：
//    - `conversation-session.entity.ts`：`memberId` FK → `members`
//      （`CASCADE`，会话依附于成员，成员被删则会话一并清理，同
//      `im_account_bindings.memberId` 既有处理手法）、`imChannel`/
//      `intentCategory`（枚举）、`roundCount`（int，默认 0）、
//      `resolvedAt`（可空）、`escalatedToWebForm`（bool，默认 false）。
//    - `conversation-message.entity.ts`：`sessionId` FK →
//      `conversation_sessions`（`CASCADE`，消息依附于会话）、`sender`/
//      `contentType`（枚举）、`rawText`（text，可空）、`attachmentRef`
//      （varchar，可空）、`anonymizedAt`（可空）。
//    - `bot-action-log.entity.ts`：`sessionId` FK → `conversation_sessions`
//      （`CASCADE`）、`actionType`（varchar）、`riskLevel`（枚举，
//      trap-7：与 `Task.priority` 无关联，独立枚举类型
//      `bot_action_risk_level_enum`）、`targetEntityType`/`targetEntityId`
//      （varchar）、`requiresConfirmation`/`rollbackAvailable`（bool，
//      NOT NULL 无默认值——应用层按 riskLevel 显式赋值，同实体文件注释
//      "riskLevel='high' 时恒为 true"）、`confirmedAt`/`rollbackExecutedAt`
//      （可空）、`status`（枚举，默认 pending_confirmation）。
// 2.【索引核对】对齐三个实体文件 `@Index` 声明：
//    - `conversation_sessions`：`(memberId, createdAt)` 复合索引、
//      `intentCategory` 单列索引。
//    - `conversation_messages`：`(sessionId, createdAt)` 复合索引。
//    - `bot_action_logs`：`(riskLevel, status)` 复合索引（高风险待确认
//      动作监控，《数据模型》§10.3"索引要点"）。
// 3.【uuid 默认值】三张表主键均用 `gen_random_uuid()`（PG13+ 内建，本仓库
//    统一约定），未使用依赖 `uuid-ossp` 扩展的 `uuid_generate_v4()`。
// 4.【enum 命名】新增 5 个枚举类型：`conversation_im_channel_enum`、
//    `conversation_intent_category_enum`、
//    `conversation_message_sender_enum`、
//    `conversation_message_content_type_enum`、`bot_action_risk_level_enum`、
//    `bot_action_log_status_enum`（共 6 个，逐一核对既有 16 个迁移文件
//    全文搜索，均无同名枚举类型，不存在重复创建风险；`im_account_channel_enum`
//    与本迁移 `conversation_im_channel_enum` 取值集合有交集但类型名不同，
//    不重复创建，trap-5 已在实体文件头部注释登记两者不共享 TS 类型）。
// 5.【down() 反依赖序】先删 `bot_action_logs`（唯一 FK + 索引 + 表），
//    再删 `conversation_messages`（FK + 索引 + 表），再删
//    `conversation_sessions`（FK + 索引 + 表），最后统一删本迁移新增的
//    6 个枚举类型——严格镜像 up() 反序（子表先于父表，FK 先于表本身，
//    表先于枚举类型）。
// 6.【真实验证】已在本地一次性 docker 容器上，从空库开始依次重放既有 16 个
//    迁移得到基线库后，真实执行本迁移 `up()`/`down()`/`up()` 重放全部成功，
//    完整命令输出见任务交付报告 `DELIVER-T28.md`"MIGVERIFY_RESULT_JSON"一节。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateBotTables1783180000000 implements MigrationInterface {
  name = "CreateBotTables1783180000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ---- conversation_sessions ----
    await queryRunner.query(
      `CREATE TYPE "public"."conversation_im_channel_enum" AS ENUM('feishu', 'dingtalk', 'wecom', 'web')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."conversation_intent_category_enum" AS ENUM('task_lifecycle', 'timetable_ocr', 'handoff', 'query', 'document_generation', 'equipment_operation', 'onboarding', 'other')`,
    );
    await queryRunner.query(
      `CREATE TABLE "conversation_sessions" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "memberId" uuid NOT NULL, "imChannel" "public"."conversation_im_channel_enum" NOT NULL, "intentCategory" "public"."conversation_intent_category_enum" NOT NULL, "roundCount" integer NOT NULL DEFAULT 0, "resolvedAt" TIMESTAMP WITH TIME ZONE, "escalatedToWebForm" boolean NOT NULL DEFAULT false, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_conversation_sessions_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_conversation_sessions_member_created" ON "conversation_sessions" ("memberId", "createdAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_conversation_sessions_intent_category" ON "conversation_sessions" ("intentCategory")`,
    );
    await queryRunner.query(
      `ALTER TABLE "conversation_sessions" ADD CONSTRAINT "FK_conversation_sessions_memberId" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    // ---- conversation_messages ----
    await queryRunner.query(
      `CREATE TYPE "public"."conversation_message_sender_enum" AS ENUM('user', 'bot')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."conversation_message_content_type_enum" AS ENUM('text', 'image', 'voice', 'file', 'forwarded_message')`,
    );
    await queryRunner.query(
      `CREATE TABLE "conversation_messages" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "sessionId" uuid NOT NULL, "sender" "public"."conversation_message_sender_enum" NOT NULL, "contentType" "public"."conversation_message_content_type_enum" NOT NULL, "rawText" text, "attachmentRef" character varying(500), "anonymizedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_conversation_messages_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_conversation_messages_session_created" ON "conversation_messages" ("sessionId", "createdAt")`,
    );
    await queryRunner.query(
      `ALTER TABLE "conversation_messages" ADD CONSTRAINT "FK_conversation_messages_sessionId" FOREIGN KEY ("sessionId") REFERENCES "conversation_sessions"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    // ---- bot_action_logs ----
    await queryRunner.query(
      `CREATE TYPE "public"."bot_action_risk_level_enum" AS ENUM('low', 'high')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."bot_action_log_status_enum" AS ENUM('pending_confirmation', 'executed', 'rejected', 'rolled_back')`,
    );
    await queryRunner.query(
      `CREATE TABLE "bot_action_logs" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "sessionId" uuid NOT NULL, "actionType" character varying(100) NOT NULL, "riskLevel" "public"."bot_action_risk_level_enum" NOT NULL, "targetEntityType" character varying(100) NOT NULL, "targetEntityId" character varying(100) NOT NULL, "requiresConfirmation" boolean NOT NULL, "confirmedAt" TIMESTAMP WITH TIME ZONE, "status" "public"."bot_action_log_status_enum" NOT NULL DEFAULT 'pending_confirmation', "rollbackAvailable" boolean NOT NULL, "rollbackExecutedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_bot_action_logs_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_bot_action_logs_risk_status" ON "bot_action_logs" ("riskLevel", "status")`,
    );
    await queryRunner.query(
      `ALTER TABLE "bot_action_logs" ADD CONSTRAINT "FK_bot_action_logs_sessionId" FOREIGN KEY ("sessionId") REFERENCES "conversation_sessions"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // bot_action_logs（最晚建的子表，最先删）
    await queryRunner.query(`ALTER TABLE "bot_action_logs" DROP CONSTRAINT "FK_bot_action_logs_sessionId"`);
    await queryRunner.query(`DROP INDEX "public"."idx_bot_action_logs_risk_status"`);
    await queryRunner.query(`DROP TABLE "bot_action_logs"`);
    await queryRunner.query(`DROP TYPE "public"."bot_action_log_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."bot_action_risk_level_enum"`);

    // conversation_messages
    await queryRunner.query(
      `ALTER TABLE "conversation_messages" DROP CONSTRAINT "FK_conversation_messages_sessionId"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_conversation_messages_session_created"`);
    await queryRunner.query(`DROP TABLE "conversation_messages"`);
    await queryRunner.query(`DROP TYPE "public"."conversation_message_content_type_enum"`);
    await queryRunner.query(`DROP TYPE "public"."conversation_message_sender_enum"`);

    // conversation_sessions（最早建的父表，最后删）
    await queryRunner.query(
      `ALTER TABLE "conversation_sessions" DROP CONSTRAINT "FK_conversation_sessions_memberId"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_conversation_sessions_intent_category"`);
    await queryRunner.query(`DROP INDEX "public"."idx_conversation_sessions_member_created"`);
    await queryRunner.query(`DROP TABLE "conversation_sessions"`);
    await queryRunner.query(`DROP TYPE "public"."conversation_intent_category_enum"`);
    await queryRunner.query(`DROP TYPE "public"."conversation_im_channel_enum"`);
  }
}
