import { MigrationInterface, QueryRunner } from "typeorm";

export class AddTaskSyncIncidentNotificationRule1783330000000
  implements MigrationInterface
{
  name = "AddTaskSyncIncidentNotificationRule1783330000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `LOCK TABLE "notification_rules", "notification_records" IN ACCESS EXCLUSIVE MODE`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."notification_trigger_event_enum_178333_new" AS ENUM(
        'task_dispatched', 'task_accepted', 'task_due_soon', 'task_overdue',
        'task_review', 'task_reassigned', 'task_rework', 'handoff',
        'equipment_due', 'project_milestone', 'recruitment_result', 'duty_shift',
        'daily_digest', 'remind_report_to_requester', 'task_sync_incident'
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_rules" ALTER COLUMN "triggerEvent" TYPE "public"."notification_trigger_event_enum_178333_new" USING "triggerEvent"::text::"public"."notification_trigger_event_enum_178333_new"`,
    );
    await queryRunner.query(`DROP TYPE "public"."notification_trigger_event_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."notification_trigger_event_enum_178333_new" RENAME TO "notification_trigger_event_enum"`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."notification_record_status_enum_178333_new" AS ENUM(
        'pending', 'sent', 'delivered', 'failed', 'escalated_to_email', 'processing'
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ALTER COLUMN "status" DROP DEFAULT`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ALTER COLUMN "status" TYPE "public"."notification_record_status_enum_178333_new" USING "status"::text::"public"."notification_record_status_enum_178333_new"`,
    );
    await queryRunner.query(`DROP TYPE "public"."notification_record_status_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."notification_record_status_enum_178333_new" RENAME TO "notification_record_status_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ALTER COLUMN "status" SET DEFAULT 'pending'`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."notification_delivery_mode_enum" AS ENUM('fallback', 'all_required')`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD "deliveryMode" "public"."notification_delivery_mode_enum" NOT NULL DEFAULT 'fallback'`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD "providerIdempotencyKey" character varying(43)`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD "deliveryAttempts" integer NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD "firstClaimedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD "nextAttemptAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD "leaseUntil" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD "claimedBy" uuid`,
    );

    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD CONSTRAINT "chk_notification_records_delivery_mode" CHECK (
        (
          "deliveryMode" = 'fallback'
          AND "status" <> 'processing'
          AND "providerIdempotencyKey" IS NULL
          AND "deliveryAttempts" = 0
          AND "firstClaimedAt" IS NULL
          AND "nextAttemptAt" IS NULL
          AND "leaseUntil" IS NULL
          AND "claimedBy" IS NULL
        )
        OR
        (
          "deliveryMode" = 'all_required'
          AND "channel" IN ('feishu', 'email')
          AND "status" <> 'escalated_to_email'
          AND "fallbackFromRecordId" IS NULL
          AND "deduplicationKey" IS NOT NULL
          AND "providerIdempotencyKey" IS NOT NULL
          AND "providerIdempotencyKey" ~ '^[A-Za-z0-9_-]{43}$'
        )
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD CONSTRAINT "chk_notification_records_delivery_attempts" CHECK (
        "deliveryAttempts" BETWEEN 0 AND 4
        AND (
          ("deliveryAttempts" = 0 AND "firstClaimedAt" IS NULL)
          OR ("deliveryAttempts" BETWEEN 1 AND 4 AND "firstClaimedAt" IS NOT NULL)
        )
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD CONSTRAINT "chk_notification_records_delivery_claim" CHECK (
        (
          "status" = 'processing'
          AND "deliveryMode" = 'all_required'
          AND "deliveryAttempts" BETWEEN 1 AND 4
          AND "claimedBy" IS NOT NULL
          AND "leaseUntil" IS NOT NULL
          AND "nextAttemptAt" IS NULL
        )
        OR
        (
          "status" <> 'processing'
          AND "claimedBy" IS NULL
          AND "leaseUntil" IS NULL
          AND ("status" = 'pending' OR "nextAttemptAt" IS NULL)
        )
      )`,
    );

    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_notification_records_provider_idempotency_key" ON "notification_records" ("providerIdempotencyKey") WHERE "deliveryMode" = 'all_required'`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_notification_records_required_recovery" ON "notification_records" ("deliveryMode", "status", "leaseUntil", "nextAttemptAt") WHERE "deliveryMode" = 'all_required' AND "status" IN ('pending', 'processing')`,
    );

    await queryRunner.query(
      `INSERT INTO "notification_rules" (
        "triggerEvent", "recipientRoleScope", "channelsInOrder",
        "quietHoursRespected", "aggregationMode"
      ) VALUES (
        'task_sync_incident', '{}', '{feishu,email}', false, 'realtime'
      ) ON CONFLICT ("triggerEvent") DO NOTHING`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `LOCK TABLE "notification_rules", "notification_records" IN ACCESS EXCLUSIVE MODE`,
    );
    await queryRunner.query(
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1
           FROM "notification_records" AS record
           LEFT JOIN "notification_rules" AS rule ON rule."id" = record."ruleId"
           WHERE record."deliveryMode" = 'all_required'
              OR record."status" = 'processing'
              OR rule."triggerEvent" = 'task_sync_incident'
         ) THEN
           RAISE EXCEPTION USING
             ERRCODE = '23503',
             MESSAGE = 'task_sync incident notification history prevents schema downgrade';
         END IF;
       END $$`,
    );

    await queryRunner.query(
      `DELETE FROM "notification_rules" WHERE "triggerEvent" = 'task_sync_incident'`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_notification_records_required_recovery"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."uq_notification_records_provider_idempotency_key"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" DROP CONSTRAINT "chk_notification_records_delivery_claim"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" DROP CONSTRAINT "chk_notification_records_delivery_attempts"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" DROP CONSTRAINT "chk_notification_records_delivery_mode"`,
    );
    await queryRunner.query(`ALTER TABLE "notification_records" DROP COLUMN "claimedBy"`);
    await queryRunner.query(`ALTER TABLE "notification_records" DROP COLUMN "leaseUntil"`);
    await queryRunner.query(`ALTER TABLE "notification_records" DROP COLUMN "nextAttemptAt"`);
    await queryRunner.query(`ALTER TABLE "notification_records" DROP COLUMN "firstClaimedAt"`);
    await queryRunner.query(`ALTER TABLE "notification_records" DROP COLUMN "deliveryAttempts"`);
    await queryRunner.query(
      `ALTER TABLE "notification_records" DROP COLUMN "providerIdempotencyKey"`,
    );
    await queryRunner.query(`ALTER TABLE "notification_records" DROP COLUMN "deliveryMode"`);
    await queryRunner.query(`DROP TYPE "public"."notification_delivery_mode_enum"`);

    await queryRunner.query(
      `CREATE TYPE "public"."notification_record_status_enum_178333_old" AS ENUM(
        'pending', 'sent', 'delivered', 'failed', 'escalated_to_email'
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ALTER COLUMN "status" DROP DEFAULT`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ALTER COLUMN "status" TYPE "public"."notification_record_status_enum_178333_old" USING "status"::text::"public"."notification_record_status_enum_178333_old"`,
    );
    await queryRunner.query(`DROP TYPE "public"."notification_record_status_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."notification_record_status_enum_178333_old" RENAME TO "notification_record_status_enum"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ALTER COLUMN "status" SET DEFAULT 'pending'`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."notification_trigger_event_enum_178333_old" AS ENUM(
        'task_dispatched', 'task_accepted', 'task_due_soon', 'task_overdue',
        'task_review', 'task_reassigned', 'task_rework', 'handoff',
        'equipment_due', 'project_milestone', 'recruitment_result', 'duty_shift',
        'daily_digest', 'remind_report_to_requester'
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_rules" ALTER COLUMN "triggerEvent" TYPE "public"."notification_trigger_event_enum_178333_old" USING "triggerEvent"::text::"public"."notification_trigger_event_enum_178333_old"`,
    );
    await queryRunner.query(`DROP TYPE "public"."notification_trigger_event_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."notification_trigger_event_enum_178333_old" RENAME TO "notification_trigger_event_enum"`,
    );
  }
}
