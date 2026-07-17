import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * G47：飞书 Wiki 节点创建幂等标记。Wiki v2 create 节点端点官方未声明幂等键
 * （《文档20-外部集成契约矩阵》第26行 VERIFIED 结论），`feishu-write.processor.ts`
 * 用本列做两阶段提交第一阶段标记，配合崩溃恢复路径的存在性核对避免孤儿节点。
 */
export class AddFeishuNodeCreationMarker1783400000000
  implements MigrationInterface
{
  name = "AddFeishuNodeCreationMarker1783400000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "knowledge_items" ADD "feishuNodeCreationStartedAt" TIMESTAMP WITH TIME ZONE`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "knowledge_items" DROP COLUMN "feishuNodeCreationStartedAt"`,
    );
  }
}
