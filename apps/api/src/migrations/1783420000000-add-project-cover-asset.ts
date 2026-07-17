import { MigrationInterface, QueryRunner } from "typeorm";

// 手写迁移 — G57（docs/14 台账，landing 作品墙"作品封面/片子截帧"能力）：
// `projects` 表新增单列 `coverAssetId`。
//
// `authoring-migrations` 技能要求：本文件参照仓库既有迁移产出风格手写（同
// `1783410000000-add-feishu-sync-unknown-marker.ts`/
// `1783270000000-create-landing-content.ts` `heroAssetId` 列手法），过程记录
// 如下：
//
// 1.【核对】字段核对 `../modules/project/entities/project.entity.ts`
//    `coverAssetId`：`uuid`，可空，**不建 DB FK**——与同文件既有
//    `wrapupReportKnowledgeItemId`（建了 FK）不同，本列刻意比照
//    `landing_revisions.heroAssetId`（同一迁移未建 FK）的处理手法：
//    `uploaded_files` 允许被上传后从未引用，本列不参与其生命周期管理，
//    存在性由服务层 `FilesService.assertFileExists()` 校验（见
//    `project.service.ts` `assertCoverAssetExists()`），不建外键约束。
// 2.【索引核对】不新增索引——`GET /public/works` 与
//    `GET /public/works/:id/cover` 的可见性过滤仍走既有
//    `idx_projects_public_projection`（`published`/`publicVisible`/
//    `startAt`），`coverAssetId` 只是 SELECT 列表里多带出的一列，不出现在
//    任何 WHERE/ORDER BY，无需单独建索引（同 `heroAssetId` 处理一致）。
// 3.【uuid 默认值】本迁移不新建任何带默认值的 uuid 列（`coverAssetId` 无
//    默认值，可空）。
// 4.【enum 命名】本迁移不新增/不修改任何枚举类型。
// 5.【down() 反依赖序】仅一张表一列，无 FK/索引可删，`down()` 直接
//    `DROP COLUMN`，与 up() 严格镜像。
// 6.【真实验证】`node "E:\Agent program\CMC_ERP\scripts\verify-migration.mjs"
//    --reverts 1` 真验记录见任务交付报告 `DELIVERY-WORKS-COVER.md`
//    "MIGVERIFY_RESULT_JSON" 一节。
// 7.【撞车检查】`git log --all --diff-filter=A --name-only -- "*migrations*1783420000000*"`
//    全仓无命中；`ls apps/api/src/migrations` 最新为 1783410000000——本卡
//    leader 预分配的 1783420000000 未被占用。
export class AddProjectCoverAsset1783420000000 implements MigrationInterface {
  name = "AddProjectCoverAsset1783420000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "projects" ADD "coverAssetId" uuid`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "projects" DROP COLUMN "coverAssetId"`);
  }
}
