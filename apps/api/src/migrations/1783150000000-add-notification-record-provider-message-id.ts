// 手写迁移 — 给 `notification_records` 表新增 `providerMessageId` 可空列
// （T35 新增，见 `../modules/notification/entities/notification-record.entity.ts`
// 字段头部注释：《数据模型》§11.2 未登记本字段，本字段是"Resend Webhook 回执
// 需要一个关联键才能反查具体记录"这一判据的最小落地，不影响任何既有字段
// 语义/约束/索引）。
//
// 未使用 `typeorm migration:generate`（本变更过于简单——单表新增一个可空
// varchar 列，无枚举/无外键，直接手写更不容易引入生成器已知坑位，仍遵循
// 《行为纪律》§7 第3条"迁移必须手写"精神）。
import { MigrationInterface, QueryRunner } from "typeorm";

export class AddNotificationRecordProviderMessageId1783150000000
  implements MigrationInterface
{
  name = "AddNotificationRecordProviderMessageId1783150000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD "providerMessageId" character varying(255)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "notification_records" DROP COLUMN "providerMessageId"`,
    );
  }
}
