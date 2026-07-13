import { MigrationInterface, QueryRunner } from "typeorm";

export class HardenSyncOutboxWorker1783310000000 implements MigrationInterface {
  name = "HardenSyncOutboxWorker1783310000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`LOCK TABLE "sync_outbox" IN ACCESS EXCLUSIVE MODE`);
    await queryRunner.query(
      `DO $$ BEGIN
        IF EXISTS (
          SELECT 1
          FROM "sync_outbox"
          WHERE "status" IN ('retry_wait', 'failed')
        ) THEN
          RAISE EXCEPTION USING
            ERRCODE = '23514',
            MESSAGE = 'sync_outbox has historical retry_wait or failed rows without typed lastErrorSummary facts';
        END IF;
        IF EXISTS (
          SELECT 1
          FROM "sync_outbox"
          WHERE "status" NOT IN ('retry_wait', 'failed')
            AND "lastErrorSummary" IS NOT NULL
        ) THEN
          RAISE EXCEPTION USING
            ERRCODE = '23514',
            MESSAGE = 'sync_outbox has historical non-failure rows with incompatible lastErrorSummary facts';
        END IF;
      END $$`,
    );

    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD "lastErrorKind" character varying(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD "lastErrorRetriable" boolean`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_attempts_nonnegative"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD CONSTRAINT "chk_sync_outbox_attempts_lifecycle" CHECK (("status" = 'pending' AND "attempts" = 0) OR ("status" = 'retry_wait' AND "attempts" BETWEEN 1 AND 3) OR ("status" IN ('processing', 'succeeded', 'failed') AND "attempts" BETWEEN 1 AND 4) OR ("status" = 'archived' AND "attempts" BETWEEN 0 AND 4))`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD CONSTRAINT "chk_sync_outbox_error_facts" CHECK (("status" IN ('retry_wait', 'failed') AND "lastErrorSummary" IS NOT NULL AND "lastErrorKind" IS NOT NULL AND "lastErrorRetriable" IS NOT NULL) OR ("status" NOT IN ('retry_wait', 'failed') AND "lastErrorSummary" IS NULL AND "lastErrorKind" IS NULL AND "lastErrorRetriable" IS NULL))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_sync_outbox_status_lease" ON "sync_outbox" ("status", "leaseUntil")`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "FK_sync_outbox_runId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD CONSTRAINT "FK_sync_outbox_run_binding" FOREIGN KEY ("runId", "bindingId") REFERENCES "sync_runs"("id", "bindingId") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "FK_sync_outbox_run_binding"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_sync_outbox_status_lease"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_error_facts"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP CONSTRAINT "chk_sync_outbox_attempts_lifecycle"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP COLUMN "lastErrorRetriable"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" DROP COLUMN "lastErrorKind"`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD CONSTRAINT "chk_sync_outbox_attempts_nonnegative" CHECK ("attempts" >= 0)`,
    );
    await queryRunner.query(
      `ALTER TABLE "sync_outbox" ADD CONSTRAINT "FK_sync_outbox_runId" FOREIGN KEY ("runId") REFERENCES "sync_runs"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }
}
