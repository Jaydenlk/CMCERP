import { MigrationInterface, QueryRunner } from "typeorm";

// ANN-2 核心投递子系统迁移 — docs/17d §10。
//
// 新增两张表：`announcement_delivery_attempts`（细分投递记录，D7）、
// `announcement_in_app_notifications`（站内落库，D4）。不改动 ANN-1 已有
// 四张表、不改动 `notification_records` 表结构（第 4 节允许修改文件清单）。
//
// uuid 默认值统一用 `gen_random_uuid()`（authoring-migrations skill 三连坑
// 第 1 条，仓库约定，不用依赖 uuid-ossp 扩展的 `uuid_generate_v4()`）。
//
// enum 查重：`announcement_delivery_channel_enum` 是全新枚举（三连坑第 2
// 条已核实，全库无同名类型），仅两值 FEISHU|IN_APP（D13 拍板不含第三方 IM 渠道值）。
export class AnnouncementDelivery1783370000000 implements MigrationInterface {
  name = "AnnouncementDelivery1783370000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."announcement_delivery_channel_enum" AS ENUM('FEISHU', 'IN_APP')`,
    );

    await queryRunner.query(
      `CREATE TABLE "announcement_delivery_attempts" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "announcementRecipientId" uuid NOT NULL,
        "channel" "public"."announcement_delivery_channel_enum" NOT NULL,
        "status" character varying(32) NOT NULL,
        "deliveryKey" character varying(255) NOT NULL,
        "providerIdempotencyKey" character varying(43),
        "attemptCount" integer NOT NULL DEFAULT 0,
        "failureReason" character varying(100),
        "providerMessageId" character varying(255),
        "claimedBy" uuid,
        "leaseUntil" TIMESTAMP WITH TIME ZONE,
        "nextAttemptAt" TIMESTAMP WITH TIME ZONE,
        "firstAttemptAt" TIMESTAMP WITH TIME ZONE,
        "expiresAt" TIMESTAMP WITH TIME ZONE,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_announcement_delivery_attempts" PRIMARY KEY ("id")
      )`,
    );

    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts"
       ADD CONSTRAINT "fk_announcement_delivery_attempts_recipient"
       FOREIGN KEY ("announcementRecipientId") REFERENCES "announcement_recipients"("id")
       ON DELETE CASCADE ON UPDATE NO ACTION`,
    );

    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_announcement_delivery_attempts_recipient_channel"
       ON "announcement_delivery_attempts" ("announcementRecipientId", "channel")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_announcement_delivery_attempts_delivery_key"
       ON "announcement_delivery_attempts" ("deliveryKey")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_announcement_delivery_attempts_provider_idempotency_key"
       ON "announcement_delivery_attempts" ("providerIdempotencyKey")
       WHERE "channel" = 'FEISHU' AND "providerIdempotencyKey" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_announcement_delivery_attempts_recovery"
       ON "announcement_delivery_attempts" ("channel", "status", "leaseUntil", "nextAttemptAt")
       WHERE "status" IN ('PENDING', 'PROCESSING', 'WAITING_BINDING')`,
    );

    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" ADD CONSTRAINT "chk_announcement_delivery_attempts_expiry_by_channel" CHECK (
        (("channel" = 'IN_APP' AND "expiresAt" IS NULL) OR ("channel" = 'FEISHU' AND "expiresAt" IS NOT NULL))
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" ADD CONSTRAINT "chk_announcement_delivery_attempts_waiting_binding_feishu_only" CHECK (
        ("channel" = 'FEISHU' OR "status" <> 'WAITING_BINDING')
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" ADD CONSTRAINT "chk_announcement_delivery_attempts_attempt_count_range" CHECK (
        (("channel" = 'FEISHU' AND "attemptCount" BETWEEN 0 AND 4) OR ("channel" = 'IN_APP' AND "attemptCount" BETWEEN 0 AND 3))
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" ADD CONSTRAINT "chk_announcement_delivery_attempts_claim_fields" CHECK (
        (("status" = 'PROCESSING' AND "claimedBy" IS NOT NULL AND "leaseUntil" IS NOT NULL) OR ("status" <> 'PROCESSING' AND "claimedBy" IS NULL AND "leaseUntil" IS NULL))
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" ADD CONSTRAINT "chk_announcement_delivery_attempts_failure_reason_required" CHECK (
        ("status" NOT IN ('FAILED_PERMANENT', 'FAILED_RETRYABLE') OR "failureReason" IS NOT NULL)
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" ADD CONSTRAINT "chk_announcement_delivery_attempts_provider_idempotency_key_feishu_only" CHECK (
        ("channel" = 'FEISHU' OR "providerIdempotencyKey" IS NULL)
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" ADD CONSTRAINT "chk_announcement_delivery_attempts_status_by_channel" CHECK (
        (
          "channel" = 'FEISHU'
          AND "status" IN ('PENDING', 'PROCESSING', 'WAITING_BINDING', 'SENT', 'FAILED_RETRYABLE', 'FAILED_PERMANENT')
        )
        OR
        (
          "channel" = 'IN_APP'
          AND "status" IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED_PERMANENT')
        )
      )`,
    );

    await queryRunner.query(
      `CREATE TABLE "announcement_in_app_notifications" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "announcementRecipientId" uuid NOT NULL,
        "memberId" uuid NOT NULL,
        "title" character varying(120) NOT NULL,
        "bodyMarkdown" character varying(5000) NOT NULL,
        "readAt" TIMESTAMP WITH TIME ZONE,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_announcement_in_app_notifications" PRIMARY KEY ("id")
      )`,
    );

    await queryRunner.query(
      `ALTER TABLE "announcement_in_app_notifications"
       ADD CONSTRAINT "fk_announcement_in_app_notifications_recipient"
       FOREIGN KEY ("announcementRecipientId") REFERENCES "announcement_recipients"("id")
       ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_in_app_notifications"
       ADD CONSTRAINT "fk_announcement_in_app_notifications_member"
       FOREIGN KEY ("memberId") REFERENCES "members"("id")
       ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );

    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_announcement_in_app_notifications_recipient"
       ON "announcement_in_app_notifications" ("announcementRecipientId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // down 按依赖逆序（authoring-migrations skill 三连坑第 3 条）：先删无枚举
    // 依赖的 announcement_in_app_notifications 表；再删
    // announcement_delivery_attempts 的 CHECK/索引/FK/表；最后 DROP TYPE。
    await queryRunner.query(
      `DROP INDEX "public"."idx_announcement_in_app_notifications_recipient"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_in_app_notifications" DROP CONSTRAINT "fk_announcement_in_app_notifications_member"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_in_app_notifications" DROP CONSTRAINT "fk_announcement_in_app_notifications_recipient"`,
    );
    await queryRunner.query(`DROP TABLE "announcement_in_app_notifications"`);

    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" DROP CONSTRAINT "chk_announcement_delivery_attempts_status_by_channel"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" DROP CONSTRAINT "chk_announcement_delivery_attempts_provider_idempotency_key_feishu_only"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" DROP CONSTRAINT "chk_announcement_delivery_attempts_failure_reason_required"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" DROP CONSTRAINT "chk_announcement_delivery_attempts_claim_fields"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" DROP CONSTRAINT "chk_announcement_delivery_attempts_attempt_count_range"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" DROP CONSTRAINT "chk_announcement_delivery_attempts_waiting_binding_feishu_only"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" DROP CONSTRAINT "chk_announcement_delivery_attempts_expiry_by_channel"`,
    );

    await queryRunner.query(
      `DROP INDEX "public"."idx_announcement_delivery_attempts_recovery"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_announcement_delivery_attempts_provider_idempotency_key"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_announcement_delivery_attempts_delivery_key"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_announcement_delivery_attempts_recipient_channel"`,
    );

    await queryRunner.query(
      `ALTER TABLE "announcement_delivery_attempts" DROP CONSTRAINT "fk_announcement_delivery_attempts_recipient"`,
    );
    await queryRunner.query(`DROP TABLE "announcement_delivery_attempts"`);

    await queryRunner.query(`DROP TYPE "public"."announcement_delivery_channel_enum"`);
  }
}
