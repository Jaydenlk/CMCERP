import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 安全修复迁移（跨用户委托会话注入漏洞，2026-07-17，详见
 * `DELIVERY-SEC-INJECT.md`）：`conversation_sessions` 新增 `originatedFrom`
 * 列（`'direct' | 'delegation'`，NOT NULL DEFAULT 'direct'）。
 *
 * 背景：docs/09 §3.4 原设计要求委托流程建 A 的 targetSession 时"标记为
 * delegation-target"，实现代码此前从未落地这个标记，导致
 * `OrchestratorService.getOrCreateSession()`（B 的常规对话取/建会话入口）
 * 会把委托编排建的会话当成 B 自己"未收口"的常规会话复用，A 在委托流程里
 * 写入的任意文本因此会作为 B 的 bot"历史发言"污染 B 之后每一轮对 GLM 的
 * 请求（`orchestrator.service.ts` `loadRecentHistory()` 把 `sender==='bot'`
 * 映射为 `role:'assistant'`）。
 *
 * 迁移只新增一列，`DEFAULT 'direct'` 覆盖全部既有历史行（含既有历史委托
 * 会话——它们退回默认"未标记"状态，不会被错误标记为更危险的状态；应用层
 * 修复（`delegation-orchestrator.service.ts` 建会话时显式传
 * `originatedFrom:'delegation'`）只对本迁移之后新建的委托会话生效，属于
 * 安全补丁的正常时间线边界，不需要也无法逆向推断历史行的真实来源）。
 *
 * K=1（本迁移文件数）。真实验证命令与结果见
 * `DELIVERY-SEC-INJECT.md`"迁移验证"一节（`verify-migration.mjs --reverts 1`）。
 */
export class AddConversationSessionOrigin1783440000000
  implements MigrationInterface
{
  name = "AddConversationSessionOrigin1783440000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."conversation_session_origin_enum" AS ENUM('direct', 'delegation')`,
    );
    await queryRunner.query(
      `ALTER TABLE "conversation_sessions" ADD "originatedFrom" "public"."conversation_session_origin_enum" NOT NULL DEFAULT 'direct'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "conversation_sessions" DROP COLUMN "originatedFrom"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."conversation_session_origin_enum"`,
    );
  }
}
