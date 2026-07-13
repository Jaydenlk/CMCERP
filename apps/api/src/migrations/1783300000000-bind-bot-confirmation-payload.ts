import { MigrationInterface, QueryRunner } from "typeorm";

/** 让高风险确认事实绑定精确动作参数，并支持事务内一次性消费。 */
export class BindBotConfirmationPayload1783300000000 implements MigrationInterface {
  name = "BindBotConfirmationPayload1783300000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "bot_action_logs" ADD "confirmationPayload" jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "bot_action_logs" ADD "confirmationPayloadFingerprint" character varying(64)`,
    );
    await queryRunner.query(
      `ALTER TABLE "bot_action_logs" ADD "consumedAt" TIMESTAMP WITH TIME ZONE`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "bot_action_logs" DROP COLUMN "consumedAt"`);
    await queryRunner.query(
      `ALTER TABLE "bot_action_logs" DROP COLUMN "confirmationPayloadFingerprint"`,
    );
    await queryRunner.query(`ALTER TABLE "bot_action_logs" DROP COLUMN "confirmationPayload"`);
  }
}
