// 手写迁移 — 招新与邀请码域建表（T39 落地，《数据模型》§12/《接口》§3.11）：
// `RecruitmentApplication` 一张新表。
//
// 归属决定（详见 `../modules/recruitment/recruitment.module.ts` 头部注释）：
// `InviteCode`/`InviteCodeUsageRecord` 两张表已由 T03 迁移
// `1783025211867-create-invite-code.ts` 建成，本迁移不重复建表，
// `recruitment/` 模块直接复用既有表结构。本迁移只新增
// `recruitment_applications` 一张表，K=1。
//
// 《行为纪律》§7 第3条要求：本文件参照仓库既有迁移的产出风格手写（同
// `1783140000000-create-schedule.ts`/`1783110000000-create-equipment.ts`
// 手法），产出后经人工逐行审查，过程记录如下：
//
// 1.【核对】字段逐一核对
//    `../modules/recruitment/entities/recruitment-application.entity.ts`：
//    - `feishuFormRecordId`（唯一，飞书原生表单记录 ID）、`name`/`phone`/
//      `email`（表单原始字段）、`photoAttachment`/`signatureAttachment`
//      （jsonb 数组，飞书附件 URL/token 列表）、`status`（枚举，默认
//      `submitted`）、`dedupKey`（手机号规范化去重键）、
//      `mergedIntoMemberId` FK → `members`（可空，`SET NULL`——报名记录本身
//      不因目标成员被删除而失去意义，与 `equipment.responsibleMemberId`
//      同一"责任人可选"处理手法，不同于 `duty_roster_entries.memberId` 的
//      `CASCADE`）、`lastSyncedAt`（可空，同步时间戳）。
// 2.【索引核对】对齐实体文件 `@Index` 声明：
//    - `feishuFormRecordId` 唯一索引（`@Entity` 列级 `unique: true` 已隐式
//      建索引，另加 `@Index` 具名索引，同 `invite_codes.codeValue` 既有
//      写法——一处 `UNIQUE` 约束 + 一处具名索引，保持仓库现有风格一致）。
//    - `dedupKey` 非唯一索引（去重合并查询高频路径，同一 `dedupKey` 允许
//      对应多条历史报名记录，去重判断在应用层 `mergeApplication()` 完成，
//      不在数据库层加唯一约束）。
//    - `status` 非唯一索引（管理端按状态筛选列表，同
//      `invite_codes.status`/`duty_roster_entries` 同类查询模式）。
// 3.【uuid 默认值】主键用 `gen_random_uuid()`（PG13+ 内建，本仓库统一约定），
//    未使用依赖 `uuid-ossp` 扩展的 `uuid_generate_v4()`。
// 4.【enum 命名】新增 `recruitment_application_status_enum`，核对既有 13 个
//    迁移文件全文搜索，无同名枚举类型，不存在重复创建风险；`invite_code_*`
//    两个枚举类型已由 T03 迁移建成，本迁移不重复创建。
// 5.【down() 反依赖序】先删本表唯一 FK（`mergedIntoMemberId`）→ 再删本表
//    三个索引 → 再删本表本身 → 最后删本迁移新增的枚举类型
//    （`recruitment_application_status_enum`），与 up() 严格镜像反序。
// 6.【真实验证】已在本地一次性 docker 容器上，从空库开始依次重放既有 14 个
//    迁移得到基线库后，真实执行本迁移 `up()`（1 条 `CREATE TYPE` + 1 条
//    `CREATE TABLE` + 3 条 `CREATE INDEX` + 1 条 `ALTER TABLE ... ADD
//    CONSTRAINT` 全部成功）与 `down()`（按依赖反序全部回滚成功，`\dt`
//    确认新表已清空，其余既有表完全未受影响），并重新执行 `up()` 确认可
//    重复应用；完整命令输出见任务交付报告 `DELIVER-T39.md`
//    "MIGVERIFY_RESULT_JSON"一节。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateRecruitmentApplication1783170000000 implements MigrationInterface {
  name = "CreateRecruitmentApplication1783170000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."recruitment_application_status_enum" AS ENUM('submitted', 'pending_review', 'approved', 'rejected', 'onboarded')`,
    );

    await queryRunner.query(
      `CREATE TABLE "recruitment_applications" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "feishuFormRecordId" character varying(100) NOT NULL, "name" character varying(100) NOT NULL, "phone" character varying(30) NOT NULL, "email" character varying(200) NOT NULL, "photoAttachment" jsonb NOT NULL, "signatureAttachment" jsonb NOT NULL, "status" "public"."recruitment_application_status_enum" NOT NULL DEFAULT 'submitted', "dedupKey" character varying(30) NOT NULL, "mergedIntoMemberId" uuid, "lastSyncedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_recruitment_applications_feishuFormRecordId" UNIQUE ("feishuFormRecordId"), CONSTRAINT "PK_recruitment_applications_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_recruitment_applications_feishu_record" ON "recruitment_applications" ("feishuFormRecordId")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_recruitment_applications_dedup_key" ON "recruitment_applications" ("dedupKey")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_recruitment_applications_status" ON "recruitment_applications" ("status")`,
    );

    await queryRunner.query(
      `ALTER TABLE "recruitment_applications" ADD CONSTRAINT "FK_recruitment_applications_mergedIntoMemberId" FOREIGN KEY ("mergedIntoMemberId") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "recruitment_applications" DROP CONSTRAINT "FK_recruitment_applications_mergedIntoMemberId"`,
    );

    await queryRunner.query(`DROP INDEX "public"."idx_recruitment_applications_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_recruitment_applications_dedup_key"`);
    await queryRunner.query(`DROP INDEX "public"."idx_recruitment_applications_feishu_record"`);
    await queryRunner.query(`DROP TABLE "recruitment_applications"`);

    await queryRunner.query(`DROP TYPE "public"."recruitment_application_status_enum"`);
  }
}
