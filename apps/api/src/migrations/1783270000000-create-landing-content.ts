// 手写迁移 — landing 内容域两实体建表（LAND-1 落地，docs/17 §2 批次2）：
// `LandingContent`（单例指针）/`LandingRevision`（不可变，5 固定区块）。
//
// `authoring-migrations` 技能要求：本文件参照仓库既有迁移产出风格手写（同
// `1783250000000-create-announcement.ts` 手法），过程记录如下：
//
// 1.【核对】两张表字段逐一核对
//    `../modules/landing/entities/{landing-content,landing-revision}.entity.ts`：
//    - `landing_contents`：单例，主键固定值
//      `00000000-0000-4000-8000-000000000001`（由服务层
//      `SINGLETON_LANDING_CONTENT_ID` 常量首次 INSERT 写入，不在迁移里
//      预插入种子行——迁移只建表结构，首次内容由 `LandingService.
//      getOrCreateContent()` 运行期创建，符合仓库既有"迁移不写业务种子
//      数据"惯例，见 `contribution_weight_configs` 等既有迁移同样只建表
//      不插种子行）；`draftRevisionId` 非空 uuid；`publishedRevisionId`
//      可空 uuid；两者均 FK → `landing_revisions`（`RESTRICT`——revision
//      不可变也不可删，被 `LandingContent` 指针引用时更不可删，双重
//      保险，同 `announcement_publications.revisionId` FK 处理精神）。
//    - `landing_revisions`：`(landingContentId, revisionNumber)` 唯一；
//      五个固定区块字段逐一对应实体列（长度上限见实体文件注释）；
//      `footerLinks` jsonb 数组默认空；`landingContentId` **不建 FK**
//      到 `landing_contents`（与 announcement 相反方向：这里是
//      revision→content 单例的从属关系，但 `landing_contents` 首次创建时
//      恰好需要先插入一行 `landing_revisions`（`initialRevision`）再插入
//      `landing_contents` 行本身——若 `landing_revisions.landingContentId`
//      建 FK 指向尚未存在的 `landing_contents` 单例行会导致插入顺序死锁
//      式循环依赖；`LandingContent→LandingRevision` 两个方向的 FK 中，
//      只需一个方向真正建约束即可保证引用完整性，服务层
//      `getOrCreateContent()` 保证 `landingContentId` 恒等于唯一合法单例
//      id，此处不重复建反向 FK）；`createdByMemberId` FK → `members`
//      （`RESTRICT`，卡文"Member FK 全 RESTRICT"惯例）。
// 2.【索引核对】对齐实体文件 `@Index` 声明：
//    - `landing_revisions.(landingContentId, revisionNumber)` 唯一索引
//      （不可变版本号递增核心约束，同 `announcement_revisions` 先例）。
// 3.【uuid 默认值】`landing_revisions` 主键用 `gen_random_uuid()`
//    （PG13+ 内建，仓库统一约定）；`landing_contents` 主键**不设默认值**
//    （固定值由应用层显式插入，不依赖数据库生成）。
// 4.【enum 命名】本迁移不新增任何枚举类型（两表均为 varchar/int/boolean/
//    jsonb/timestamptz/uuid 列，无 enum 列）。
// 5.【down() 反依赖序】先删 `landing_contents` 的两个 FK（`draftRevisionId`/
//    `publishedRevisionId`）→ 删 `landing_revisions` 的一个 FK
//    （`createdByMemberId`）→ 按"子表→父表"顺序删索引+表（先
//    `landing_contents` 后 `landing_revisions`，因为 `landing_contents`
//    持有指向 `landing_revisions` 的 FK，必须先删持有 FK 的一方——注意这里
//    "父/子"不是常规意义上的"谁引用谁"单向层级，而是"谁的 FK 约束尚未释放"
//    决定删表顺序：`landing_contents` 有 FK 指向 `landing_revisions`，故
//    `landing_contents` 必须先删）。
// 6.【真实验证】见任务交付报告 `FIX-LAND1.md` "MIGVERIFY_RESULT_JSON" 一节
//    （`node scripts/verify-migration.mjs --reverts 1`：空库全量 up → down
//    → re-up 全绿）。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateLandingContent1783270000000 implements MigrationInterface {
  name = "CreateLandingContent1783270000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "landing_revisions" (` +
        `"id" uuid NOT NULL DEFAULT gen_random_uuid(), ` +
        `"landingContentId" uuid NOT NULL, ` +
        `"revisionNumber" integer NOT NULL, ` +
        `"heroEyebrow" character varying(40) NOT NULL, ` +
        `"heroTitle" character varying(60) NOT NULL, ` +
        `"heroSubtitle" character varying(200) NOT NULL, ` +
        `"heroPrimaryCtaLabel" character varying(20) NOT NULL, ` +
        `"heroPrimaryCtaHref" character varying(2048) NOT NULL, ` +
        `"heroAssetId" uuid, ` +
        `"recruitmentEnabled" boolean NOT NULL, ` +
        `"recruitmentTitle" character varying(60) NOT NULL, ` +
        `"recruitmentBody" character varying(500) NOT NULL, ` +
        `"recruitmentCtaLabel" character varying(20) NOT NULL, ` +
        `"recruitmentCtaHref" character varying(2048) NOT NULL, ` +
        `"recruitmentStartsAt" TIMESTAMP WITH TIME ZONE, ` +
        `"recruitmentEndsAt" TIMESTAMP WITH TIME ZONE, ` +
        `"announcementSectionEnabled" boolean NOT NULL, ` +
        `"announcementSectionHeading" character varying(40) NOT NULL, ` +
        `"announcementSectionMaxItems" integer NOT NULL, ` +
        `"featuredWorksSectionEnabled" boolean NOT NULL, ` +
        `"featuredWorksSectionHeading" character varying(40) NOT NULL, ` +
        `"featuredWorksSectionMaxItems" integer NOT NULL, ` +
        `"footerContactText" character varying(120) NOT NULL, ` +
        `"footerLinks" jsonb NOT NULL DEFAULT '[]', ` +
        `"createdByMemberId" uuid NOT NULL, ` +
        `"createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `CONSTRAINT "PK_landing_revisions_id" PRIMARY KEY ("id")` +
        `)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_landing_revisions_content_revision" ON "landing_revisions" ("landingContentId", "revisionNumber")`,
    );

    await queryRunner.query(
      `CREATE TABLE "landing_contents" (` +
        `"id" uuid NOT NULL, ` +
        `"draftRevisionId" uuid NOT NULL, ` +
        `"publishedRevisionId" uuid, ` +
        `"createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `"updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), ` +
        `CONSTRAINT "PK_landing_contents_id" PRIMARY KEY ("id")` +
        `)`,
    );

    await queryRunner.query(
      `ALTER TABLE "landing_revisions" ADD CONSTRAINT "FK_landing_revisions_createdByMemberId" FOREIGN KEY ("createdByMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "landing_contents" ADD CONSTRAINT "FK_landing_contents_draftRevisionId" FOREIGN KEY ("draftRevisionId") REFERENCES "landing_revisions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "landing_contents" ADD CONSTRAINT "FK_landing_contents_publishedRevisionId" FOREIGN KEY ("publishedRevisionId") REFERENCES "landing_revisions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "landing_contents" DROP CONSTRAINT "FK_landing_contents_publishedRevisionId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "landing_contents" DROP CONSTRAINT "FK_landing_contents_draftRevisionId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "landing_revisions" DROP CONSTRAINT "FK_landing_revisions_createdByMemberId"`,
    );

    await queryRunner.query(`DROP TABLE "landing_contents"`);

    await queryRunner.query(`DROP INDEX "public"."idx_landing_revisions_content_revision"`);
    await queryRunner.query(`DROP TABLE "landing_revisions"`);
  }
}
