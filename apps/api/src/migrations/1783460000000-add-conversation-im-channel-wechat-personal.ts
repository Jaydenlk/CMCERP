import { MigrationInterface, QueryRunner } from "typeorm";

// 手写迁移 — W2（docs/26 §5 生活化只读接入大脑）：`conversation_im_channel_enum`
// 新增值 `wechat_personal`，供 `conversation_sessions.imChannel` 记录微信个人号
// ClawBot 通道产生的会话（W1 阶段该枚举未含微信值，见
// `conversation-session.entity.ts` 头部注释"W2 追加"一节）。
//
// `authoring-migrations` 技能三连坑核对：
// 1.【uuid 默认值】本迁移不新建任何带默认值的 uuid 列，无涉。
// 2.【enum 重复创建】`conversation_im_channel_enum` 已由
//    `1783180000000-create-bot-tables.ts` 创建；Postgres 枚举新增值不能用
//    `ALTER TYPE ... ADD VALUE` 直接了事（对应 `DROP VALUE` 不存在，down()
//    无法安全逆向）。改用仓库既有先例（`1783430000000-add-landing-hero-
//    uploaded-file-entity-type.ts` 同款"建新类型→迁列→删旧类型→改名"手法）。
// 3.【down() 顺序】单列单类型改动，无 FK/索引牵涉，down() 与 up() 严格镜像
//    （建旧值类型→迁列→删新类型→改名回原名）。若 down() 执行时表内已存在
//    `imChannel='wechat_personal'` 的行，`ALTER COLUMN ... TYPE ... USING
//    "imChannel"::text::"<不含wechat_personal的旧类型>"` 会自然因非法枚举值
//    抛错并回滚整个迁移事务，天然阻止"删值导致数据不可表示"，不需要额外
//    显式 guard（同 landing-hero 迁移先例）。
//
// 撞车检查：`git log --all --diff-filter=A --name-only -- "*migrations*1783460000000*"`
// 全仓无命中；`ls apps/api/src/migrations` 最新为 1783450000000（W1
// `create-member-wechat-binding.ts`）——本卡预分配的 1783460000000 未被占用。
//
// 真实验证：`node scripts/verify-migration.mjs --reverts 1`，结果记录见
// `DELIVERY-W2.md`"迁移验证"一节。
export class AddConversationImChannelWechatPersonal1783460000000
  implements MigrationInterface
{
  name = "AddConversationImChannelWechatPersonal1783460000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."conversation_im_channel_enum_178346_new" AS ENUM(
        'feishu', 'dingtalk', 'wecom', 'web', 'wechat_personal'
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "conversation_sessions" ALTER COLUMN "imChannel" TYPE "public"."conversation_im_channel_enum_178346_new" USING "imChannel"::text::"public"."conversation_im_channel_enum_178346_new"`,
    );
    await queryRunner.query(`DROP TYPE "public"."conversation_im_channel_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."conversation_im_channel_enum_178346_new" RENAME TO "conversation_im_channel_enum"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."conversation_im_channel_enum_178346_old" AS ENUM(
        'feishu', 'dingtalk', 'wecom', 'web'
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "conversation_sessions" ALTER COLUMN "imChannel" TYPE "public"."conversation_im_channel_enum_178346_old" USING "imChannel"::text::"public"."conversation_im_channel_enum_178346_old"`,
    );
    await queryRunner.query(`DROP TYPE "public"."conversation_im_channel_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."conversation_im_channel_enum_178346_old" RENAME TO "conversation_im_channel_enum"`,
    );
  }
}
