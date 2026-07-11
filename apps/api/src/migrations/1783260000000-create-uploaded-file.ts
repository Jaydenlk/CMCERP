// 手写迁移 —《任务卡》C-4（docs/17 §2 波C，2026-07-11 用户 P-2b 拍板：不走
// OSS，本地磁盘目录，签字能力砍除）建表：`uploaded_files` 一张新表。
// K=1，预分配时间戳 1783260000000（leader 派工锁定，撞车检查见下）。
//
// 《行为纪律》§7 第3条要求：本文件参照仓库既有迁移的产出风格手写（同
// `1783170000000-create-recruitment-application.ts`/
// `1783200000000-create-delegation-table.ts` 手法），产出后经人工逐行审查，
// 过程记录如下：
//
// 1.【核对】字段逐一核对
//    `../modules/files/entities/uploaded-file.entity.ts`：
//    - `id`（主键，uuid，`gen_random_uuid()` 默认值）、`objectKey`
//      （varchar(100)，磁盘文件名，恒等于 `id`）、`originalName`
//      （varchar(255)）、`mimeType`（varchar(100)）、`sizeBytes`（bigint）、
//      `uploaderMemberId` FK → `members`（`RESTRICT`——上传者被删除不应导致
//      已上传文件的归属记录连坐丢失，与 `borrow_records.borrowerMemberId`
//      同一 `RESTRICT` 处理手法，不同于"责任人可选"字段的 `SET NULL`）、
//      `entityType`（枚举，可空——上传时未必已知业务归属）、`entityId`
//      （uuid，可空，与 `entityType` 同时填写或同时为空，应用层校验）、
//      `createdAt`。本表无 `updatedAt`（文件元数据创建后不可变——`bindToEntity()`
//      更新 `entityType`/`entityId` 两列是本表唯一的写后更新场景，实体文件
//      本身未声明 `@UpdateDateColumn`，故迁移不建该列）。
// 2.【索引核对】对齐实体文件 `@Index` 声明：
//    - `(entityType, entityId)` 复合索引（下载权限判断高频查询路径：按业务
//      实体反查关联文件）。
//    - `uploaderMemberId` 单列索引（"我上传的文件"查询路径）。
// 3.【uuid 默认值】主键用 `gen_random_uuid()`（PG13+ 内建，本仓库统一约定），
//    未使用依赖 `uuid-ossp` 扩展的 `uuid_generate_v4()`。
// 4.【enum 命名】新增 `uploaded_file_entity_type_enum`，核对既有 18 个迁移
//    文件全文搜索，无同名枚举类型，不存在重复创建风险。
// 5.【down() 反依赖序】先删本表 FK（`uploaderMemberId`）→ 再删本表两个索引
//    → 再删本表本身 → 最后删本迁移新增的枚举类型
//    （`uploaded_file_entity_type_enum`），与 up() 严格镜像反序。
// 6.【真实验证】`node "E:\Agent program\CMC_ERP\scripts\verify-migration.mjs"
//    --reverts 1` 真验记录见任务交付报告 `FIX-C4.md`
//    "MIGVERIFY_RESULT_JSON" 一节。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateUploadedFile1783260000000 implements MigrationInterface {
  name = "CreateUploadedFile1783260000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."uploaded_file_entity_type_enum" AS ENUM('borrow_record', 'timetable_submission', 'recruitment_application', 'badge')`,
    );

    await queryRunner.query(
      `CREATE TABLE "uploaded_files" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "objectKey" character varying(100) NOT NULL, "originalName" character varying(255) NOT NULL, "mimeType" character varying(100) NOT NULL, "sizeBytes" bigint NOT NULL, "uploaderMemberId" uuid NOT NULL, "entityType" "public"."uploaded_file_entity_type_enum", "entityId" uuid, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_uploaded_files_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_uploaded_files_entity" ON "uploaded_files" ("entityType", "entityId")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_uploaded_files_uploader" ON "uploaded_files" ("uploaderMemberId")`,
    );

    await queryRunner.query(
      `ALTER TABLE "uploaded_files" ADD CONSTRAINT "FK_uploaded_files_uploaderMemberId" FOREIGN KEY ("uploaderMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "uploaded_files" DROP CONSTRAINT "FK_uploaded_files_uploaderMemberId"`,
    );

    await queryRunner.query(`DROP INDEX "public"."idx_uploaded_files_uploader"`);
    await queryRunner.query(`DROP INDEX "public"."idx_uploaded_files_entity"`);
    await queryRunner.query(`DROP TABLE "uploaded_files"`);

    await queryRunner.query(`DROP TYPE "public"."uploaded_file_entity_type_enum"`);
  }
}
