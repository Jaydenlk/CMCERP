import { MigrationInterface, QueryRunner } from "typeorm";

// W1 微信个人号 ClawBot 网关基建：`member_wechat_bindings` 表（docs/26 §W1，
// 绑定模型按 docs/27 §2.-1"架构纠正"改为"扫码即绑定"，非原六态绑定码设计）。
//
// 时间戳 1783450000000：核实晚于现存最新迁移 `1783430000000-add-landing-hero-
// uploaded-file-entity-type.ts`，无撞车（authoring-migrations skill 约定：
// 时间戳用 leader 预分配基址防撞车，任务书已给定并核实）。
//
// uuid 默认值用 `gen_random_uuid()`（authoring-migrations 三连坑第1条，不用
// 依赖 uuid-ossp 扩展的 `uuid_generate_v4()`）。
//
// enum 查重：`member_wechat_binding_status_enum` 是全新枚举，全库无同名类型
// （三连坑第2条已核实：`grep -rn "member_wechat_binding_status_enum"
// apps/api/src/migrations` 仅本文件命中）。
export class CreateMemberWechatBinding1783450000000 implements MigrationInterface {
  name = "CreateMemberWechatBinding1783450000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."member_wechat_binding_status_enum" AS ENUM('ACTIVE', 'REVOKED')`,
    );

    await queryRunner.query(
      `CREATE TABLE "member_wechat_bindings" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "memberId" uuid NOT NULL,
        "wechatUserId" character varying(150) NOT NULL,
        "botTokenCiphertext" text NOT NULL,
        "apiBaseUrl" character varying(255),
        "status" "public"."member_wechat_binding_status_enum" NOT NULL DEFAULT 'ACTIVE',
        "getUpdatesCursor" text NOT NULL DEFAULT '',
        "pollingPausedUntil" TIMESTAMP WITH TIME ZONE,
        "pollerLeaseOwner" character varying(100),
        "pollerLeaseExpiresAt" TIMESTAMP WITH TIME ZONE,
        "boundAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "revokedAt" TIMESTAMP WITH TIME ZONE,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_member_wechat_bindings" PRIMARY KEY ("id")
      )`,
    );

    await queryRunner.query(
      `ALTER TABLE "member_wechat_bindings"
       ADD CONSTRAINT "fk_member_wechat_bindings_member"
       FOREIGN KEY ("memberId") REFERENCES "members"("id")
       ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );

    // 1:1 双向唯一（docs/26 §末尾"用户定位确认"：微信=用户隔离，一个微信号
    // 只绑一个生效 member，一个 member 同时只有一个生效微信绑定）。只约束
    // ACTIVE 行——REVOKED 历史行允许重复（同一微信号/成员可反复解绑重绑）。
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_member_wechat_bindings_wechat_user_active"
       ON "member_wechat_bindings" ("wechatUserId")
       WHERE "status" = 'ACTIVE'`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_member_wechat_bindings_member_active"
       ON "member_wechat_bindings" ("memberId")
       WHERE "status" = 'ACTIVE'`,
    );

    // 单轮询者租约字段一致性：要么两者都空（未被任何进程持有），要么两者都非空
    // （持有中）——防止"只写了 owner 忘了写 expiresAt"这类半写入状态。
    await queryRunner.query(
      `ALTER TABLE "member_wechat_bindings" ADD CONSTRAINT "chk_member_wechat_bindings_poller_lease_fields" CHECK (
        ("pollerLeaseOwner" IS NULL AND "pollerLeaseExpiresAt" IS NULL)
        OR ("pollerLeaseOwner" IS NOT NULL AND "pollerLeaseExpiresAt" IS NOT NULL)
      )`,
    );
    // 状态与撤销时间戳一致性：REVOKED 必须有 revokedAt，ACTIVE 必须没有。
    await queryRunner.query(
      `ALTER TABLE "member_wechat_bindings" ADD CONSTRAINT "chk_member_wechat_bindings_revoked_at_consistency" CHECK (
        ("status" = 'REVOKED' AND "revokedAt" IS NOT NULL)
        OR ("status" = 'ACTIVE' AND "revokedAt" IS NULL)
      )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // down 按依赖逆序（authoring-migrations 三连坑第3条）：先删 CHECK，
    // 再删部分唯一索引，再删 FK，再删表，最后删枚举类型。
    await queryRunner.query(
      `ALTER TABLE "member_wechat_bindings" DROP CONSTRAINT "chk_member_wechat_bindings_revoked_at_consistency"`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_wechat_bindings" DROP CONSTRAINT "chk_member_wechat_bindings_poller_lease_fields"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_member_wechat_bindings_member_active"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_member_wechat_bindings_wechat_user_active"`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_wechat_bindings" DROP CONSTRAINT "fk_member_wechat_bindings_member"`,
    );
    await queryRunner.query(`DROP TABLE "member_wechat_bindings"`);
    await queryRunner.query(`DROP TYPE "public"."member_wechat_binding_status_enum"`);
  }
}
