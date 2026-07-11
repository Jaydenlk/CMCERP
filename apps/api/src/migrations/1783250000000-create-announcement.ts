// 手写迁移 — 公告域四实体建表（ANN-1 落地，docs/17 §4）：
// `Announcement`/`AnnouncementRevision`/`AnnouncementPublication`/
// `AnnouncementRecipient`。
//
// `authoring-migrations` 技能要求：本文件参照仓库既有迁移产出风格手写（同
// `1783170000000-create-recruitment-application.ts`/
// `1783200000000-create-delegation-table.ts` 手法），产出后经人工逐行审查，
// 过程记录如下：
//
// 1.【核对】四张表字段逐一核对
//    `../modules/announcement/entities/{announcement,announcement-revision,
//    announcement-publication,announcement-recipient}.entity.ts`：
//    - `announcements`：`status` 三值枚举默认 `DRAFT`；
//      `currentRevisionNumber`/`version` 整型默认 1；
//      `publishedRevisionNumber` 可空整型；`createdByMemberId` FK →
//      `members`（`RESTRICT`，卡文"Member FK 全 RESTRICT"逐字）。
//    - `announcement_revisions`：`(announcementId, revisionNumber)` 唯一；
//      `title` varchar(120)；`bodyMarkdown` varchar(5000)；`audienceKind`
//      四值枚举；`audienceValues` jsonb 数组默认空；`eventStartAt`/
//      `eventEndAt` 均可空 timestamptz；`announcementId` FK →
//      `announcements`（`RESTRICT`，卡文"Revision→RESTRICT"逐字）；
//      `createdByMemberId` FK → `members`（`RESTRICT`）。
//    - `announcement_publications`：`(announcementId, sequence)` 唯一；
//      `deliveryMode` 二值枚举；`recipientCount` 整型；`announcementId` FK
//      → `announcements`（`RESTRICT`）；`revisionId` FK →
//      `announcement_revisions`（`RESTRICT`，卡文"Publication→RESTRICT"
//      逐字：发布快照冻结指向的 revision 不可因发布记录存在而被删除——
//      revision 本身不可变也不可删，这里的 RESTRICT 是双重保险）；
//      `publishedByMemberId` 本卡未建 FK 到 `members`（仅记录发起人
//      memberId，与 `announcement_revisions.createdByMemberId` 不同——
//      后者需要 FK 保证成员存在性用于受众解析历史追溯，`publishedByMemberId`
//      纯审计字段，同 `contribution_ledger_entries` 部分审计字段不建 FK
//      的既有处理精神，避免为纯记录性字段增加不必要的级联约束面）。
//    - `announcement_recipients`：`(publicationId, memberId)` 唯一；
//      `status` 三值枚举默认 `PENDING`；`publicationId` FK →
//      `announcement_publications`（**`CASCADE`**，卡文"Recipient→CASCADE"
//      逐字——发布记录删除时受众快照随之清理）；`memberId` FK → `members`
//      （`RESTRICT`，卡文"Member FK 全 RESTRICT"逐字，禁止删除仍被受众快照
//      引用的成员）。
// 2.【索引核对】对齐实体文件 `@Index` 声明：
//    - `announcements.status` 非唯一索引（管理端按状态筛选列表，同
//      `equipment.status`/`recruitment_applications.status` 既有查询模式）。
//    - `announcement_revisions.(announcementId, revisionNumber)` 唯一索引
//      （卡文"不可变版本"核心约束）。
//    - `announcement_publications.(announcementId, sequence)` 唯一索引
//      （卡文"sequence 递增"核心约束）。
//    - `announcement_recipients.(publicationId, memberId)` 唯一索引（卡文
//      outbox 唯一约束逐字）；`announcement_recipients.status` 非唯一索引
//      （投递 worker 按 PENDING 扫描，未来 ANN-2 高频查询路径）。
// 3.【uuid 默认值】四张表主键均用 `gen_random_uuid()`（PG13+ 内建，本仓库
//    统一约定），未使用依赖 `uuid-ossp` 扩展的 `uuid_generate_v4()`。
// 4.【enum 命名】四个新枚举类型（`announcement_status_enum`/
//    `announcement_audience_kind_enum`/`announcement_delivery_mode_enum`/
//    `announcement_recipient_status_enum`）均为本迁移首次创建，核对既有 18
//    个迁移文件全文搜索无同名枚举类型，不存在重复创建风险。
// 5.【down() 反依赖序】先删 `announcement_recipients` 的两个 FK → 删
//    `announcement_publications` 的两个 FK → 删 `announcement_revisions` 的
//    两个 FK → 删 `announcements` 的一个 FK → 再按"子表→父表"顺序依次删
//    索引+表（`announcement_recipients` → `announcement_publications` →
//    `announcement_revisions` → `announcements`）→ 最后删本迁移新增的四个
//    枚举类型，与 up() 严格镜像反序。
// 6.【真实验证】见任务交付报告 `FIX-ANN1.md` "MIGVERIFY_RESULT_JSON" 一节
//    （`node scripts/verify-migration.mjs --reverts 1`：空库全量 up → down
//    → re-up 全绿）。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateAnnouncement1783250000000 implements MigrationInterface {
  name = "CreateAnnouncement1783250000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."announcement_status_enum" AS ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."announcement_audience_kind_enum" AS ENUM('PUBLIC', 'ALL_MEMBERS', 'DEPARTMENTS', 'ROLES')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."announcement_delivery_mode_enum" AS ENUM('BROADCAST', 'SILENT')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."announcement_recipient_status_enum" AS ENUM('PENDING', 'DISPATCHED', 'FAILED')`,
    );

    await queryRunner.query(
      `CREATE TABLE "announcements" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "status" "public"."announcement_status_enum" NOT NULL DEFAULT 'DRAFT', "currentRevisionNumber" integer NOT NULL DEFAULT 1, "publishedRevisionNumber" integer, "createdByMemberId" uuid NOT NULL, "version" integer NOT NULL DEFAULT 1, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_announcements_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_announcements_status" ON "announcements" ("status")`,
    );

    await queryRunner.query(
      `CREATE TABLE "announcement_revisions" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "announcementId" uuid NOT NULL, "revisionNumber" integer NOT NULL, "title" character varying(120) NOT NULL, "bodyMarkdown" character varying(5000) NOT NULL, "audienceKind" "public"."announcement_audience_kind_enum" NOT NULL, "audienceValues" jsonb NOT NULL DEFAULT '[]', "eventStartAt" TIMESTAMP WITH TIME ZONE, "eventEndAt" TIMESTAMP WITH TIME ZONE, "createdByMemberId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_announcement_revisions_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_announcement_revisions_announcement_revision" ON "announcement_revisions" ("announcementId", "revisionNumber")`,
    );

    await queryRunner.query(
      `CREATE TABLE "announcement_publications" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "announcementId" uuid NOT NULL, "revisionId" uuid NOT NULL, "sequence" integer NOT NULL, "deliveryMode" "public"."announcement_delivery_mode_enum" NOT NULL, "recipientCount" integer NOT NULL, "publishedByMemberId" uuid NOT NULL, "publishedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_announcement_publications_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_announcement_publications_announcement_sequence" ON "announcement_publications" ("announcementId", "sequence")`,
    );

    await queryRunner.query(
      `CREATE TABLE "announcement_recipients" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "publicationId" uuid NOT NULL, "memberId" uuid NOT NULL, "status" "public"."announcement_recipient_status_enum" NOT NULL DEFAULT 'PENDING', "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_announcement_recipients_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_announcement_recipients_publication_member" ON "announcement_recipients" ("publicationId", "memberId")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_announcement_recipients_status" ON "announcement_recipients" ("status")`,
    );

    await queryRunner.query(
      `ALTER TABLE "announcements" ADD CONSTRAINT "FK_announcements_createdByMemberId" FOREIGN KEY ("createdByMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_revisions" ADD CONSTRAINT "FK_announcement_revisions_announcementId" FOREIGN KEY ("announcementId") REFERENCES "announcements"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_revisions" ADD CONSTRAINT "FK_announcement_revisions_createdByMemberId" FOREIGN KEY ("createdByMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_publications" ADD CONSTRAINT "FK_announcement_publications_announcementId" FOREIGN KEY ("announcementId") REFERENCES "announcements"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_publications" ADD CONSTRAINT "FK_announcement_publications_revisionId" FOREIGN KEY ("revisionId") REFERENCES "announcement_revisions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_recipients" ADD CONSTRAINT "FK_announcement_recipients_publicationId" FOREIGN KEY ("publicationId") REFERENCES "announcement_publications"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_recipients" ADD CONSTRAINT "FK_announcement_recipients_memberId" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "announcement_recipients" DROP CONSTRAINT "FK_announcement_recipients_memberId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_recipients" DROP CONSTRAINT "FK_announcement_recipients_publicationId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_publications" DROP CONSTRAINT "FK_announcement_publications_revisionId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_publications" DROP CONSTRAINT "FK_announcement_publications_announcementId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_revisions" DROP CONSTRAINT "FK_announcement_revisions_createdByMemberId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcement_revisions" DROP CONSTRAINT "FK_announcement_revisions_announcementId"`,
    );
    await queryRunner.query(
      `ALTER TABLE "announcements" DROP CONSTRAINT "FK_announcements_createdByMemberId"`,
    );

    await queryRunner.query(`DROP INDEX "public"."idx_announcement_recipients_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_announcement_recipients_publication_member"`);
    await queryRunner.query(`DROP TABLE "announcement_recipients"`);

    await queryRunner.query(
      `DROP INDEX "public"."idx_announcement_publications_announcement_sequence"`,
    );
    await queryRunner.query(`DROP TABLE "announcement_publications"`);

    await queryRunner.query(
      `DROP INDEX "public"."idx_announcement_revisions_announcement_revision"`,
    );
    await queryRunner.query(`DROP TABLE "announcement_revisions"`);

    await queryRunner.query(`DROP INDEX "public"."idx_announcements_status"`);
    await queryRunner.query(`DROP TABLE "announcements"`);

    await queryRunner.query(`DROP TYPE "public"."announcement_recipient_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."announcement_delivery_mode_enum"`);
    await queryRunner.query(`DROP TYPE "public"."announcement_audience_kind_enum"`);
    await queryRunner.query(`DROP TYPE "public"."announcement_status_enum"`);
  }
}
