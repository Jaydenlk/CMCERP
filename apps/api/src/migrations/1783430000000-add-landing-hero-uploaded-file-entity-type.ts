import { MigrationInterface, QueryRunner } from "typeorm";

// 手写迁移 — G62（docs/14 台账，landing hero 图片链路两个后端缺口之二：
// `files.service#canDownload()` 只认上传者本人，IC 角色换账号预览会真
// 403）：`uploaded_file_entity_type_enum` 新增一个值 `landing_hero`，供
// `../modules/landing/landing.service.ts` `updateContent()` 把 hero 图绑定
// entityType，`../modules/files/files.service.ts` `canDownload()` 按该
// entityType 放行 IC 角色（同 badge/recruitment_application 既有判据手法，
// 不新发明鉴权模型）。
//
// `authoring-migrations` 技能三连坑核对：
// 1.【uuid 默认值】本迁移不新建任何带默认值的 uuid 列，无涉。
// 2.【enum 重复创建】`uploaded_file_entity_type_enum` 已由
//    `1783260000000-create-uploaded-file.ts` 创建；Postgres 枚举新增值不能
//    用生成器常见的 `ALTER TYPE ... ADD VALUE`直接了事——该语句虽然 PG12+
//    可在事务内执行，但对应的 `DROP VALUE` 并不存在，down() 无法直接逆向。
//    本迁移改用仓库既有先例
//    `1783330000000-add-task-sync-incident-notification-rule.ts`
//    （`notification_trigger_event_enum`/`notification_record_status_enum`
//    两次扩值）同一"建新类型→迁列→删旧类型→改名"手法，天然支持安全 down()。
// 3.【down() 顺序】单列单类型改动，无 FK/索引牵涉，down() 与 up() 严格镜像
//    （建旧值类型→迁列→删新类型→改名回原名）。若 down() 执行时表内已存在
//    `entityType='landing_hero'` 的行，`ALTER COLUMN ... TYPE ... USING
//    "entityType"::text::"<不含landing_hero的旧类型>"` 会自然因非法枚举值
//    抛错并回滚整个迁移事务，天然阻止"删值导致数据不可表示"，不需要额外
//    显式 guard（同类单列场景，事务级失败已经是最小化安全网）。
//
// 撞车检查：`git log --all --diff-filter=A --name-only -- "*migrations*1783430000000*"`
// 全仓无命中；`ls apps/api/src/migrations` 最新为 1783420000000——leader 预
// 分配的 1783430000000 未被占用。
//
// 真实验证：`node "E:\Agent program\CMC_ERP\scripts\verify-migration.mjs"
// --reverts 1` 真验记录见任务交付报告 `DELIVERY-LANDING-HERO.md`
// "MIGVERIFY_RESULT_JSON" 一节。
export class AddLandingHeroUploadedFileEntityType1783430000000
  implements MigrationInterface
{
  name = "AddLandingHeroUploadedFileEntityType1783430000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."uploaded_file_entity_type_enum_178343_new" AS ENUM(
        'borrow_record', 'timetable_submission', 'recruitment_application', 'badge', 'landing_hero'
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "uploaded_files" ALTER COLUMN "entityType" TYPE "public"."uploaded_file_entity_type_enum_178343_new" USING "entityType"::text::"public"."uploaded_file_entity_type_enum_178343_new"`,
    );
    await queryRunner.query(`DROP TYPE "public"."uploaded_file_entity_type_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."uploaded_file_entity_type_enum_178343_new" RENAME TO "uploaded_file_entity_type_enum"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."uploaded_file_entity_type_enum_178343_old" AS ENUM(
        'borrow_record', 'timetable_submission', 'recruitment_application', 'badge'
      )`,
    );
    await queryRunner.query(
      `ALTER TABLE "uploaded_files" ALTER COLUMN "entityType" TYPE "public"."uploaded_file_entity_type_enum_178343_old" USING "entityType"::text::"public"."uploaded_file_entity_type_enum_178343_old"`,
    );
    await queryRunner.query(`DROP TYPE "public"."uploaded_file_entity_type_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."uploaded_file_entity_type_enum_178343_old" RENAME TO "uploaded_file_entity_type_enum"`,
    );
  }
}
