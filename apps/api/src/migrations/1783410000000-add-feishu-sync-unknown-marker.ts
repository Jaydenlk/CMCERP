import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * G47 换设计（codex-56/sol 两轮审计 FAIL 后用户拍板：崩溃后绝不自动重建，
 * 改为 UNKNOWN + 人工调和）：飞书 Wiki create 节点端点官方未声明幂等键，
 * `listAllChildren` 也没有读后写一致性 SLA（《文档20-外部集成契约矩阵》
 * 第26/27行 VERIFIED 结论）——客户端无法从"探测未命中"安全推出"create
 * 未发生"。`feishu-write.processor.ts` 重放时若 `feishuNodeCreationStartedAt`
 * 非空但 `feishuDocId` 仍为空，不再靠标题匹配自动找回/重建，而是落本列
 * 时间戳，标记该 KnowledgeItem 进入人工调和队列（见 `RUNBOOK.md` §6 G47
 * 小节的查询 SQL 与调和步骤）。
 */
export class AddFeishuSyncUnknownMarker1783410000000
  implements MigrationInterface
{
  name = "AddFeishuSyncUnknownMarker1783410000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "knowledge_items" ADD "feishuSyncUnknownAt" TIMESTAMP WITH TIME ZONE`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "knowledge_items" DROP COLUMN "feishuSyncUnknownAt"`,
    );
  }
}
