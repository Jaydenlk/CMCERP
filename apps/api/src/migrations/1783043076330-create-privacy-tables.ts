// 手写/精简迁移 — `audit_logs` + `data_retention_configs` 两表建表（T04 落地
// 的 `AuditLog`/`DataRetentionConfig` 实体，见 `../modules/privacy/entities/`，
// 《数据模型》§14.1/§14.2）。TASM 任务转办事项第①条（`docs/00-总纲.md` T04
// 行"转办→TASM"备注）：T04 交付时两实体已落地但一直无迁移，本迁移补齐。
//
// 《行为纪律》§7第3条要求：本文件由 `typeorm migration:generate`（对照本地
// docker-compose postgres:15 容器，先重放既有四个迁移
// `1783017021716-create-org-timetable`/`1783020000000-create-task`/
// `1783025211867-create-invite-code`/`1783030000000-add-person-field-fk` 得到
// "迁移前基线"，再用只含 `AuditLog`/`DataRetentionConfig` 两实体、
// `uuidExtension: "pgcrypto"` 的一次性 `DataSource` 生成 diff）自动生成初稿后，
// 经人工逐行审查，过程记录如下（完整记录另见任务交付报告"迁移审查记录"
// 一节）：
//
// 1.【修正】自动生成初稿默认使用 `uuid_generate_v4()`（需要 `uuid-ossp`
//    扩展）。审查后与既有先例（`1783017021716-create-org-timetable.ts` 头部
//    注释）保持一致，改用 Postgres 13+ 内置的 `gen_random_uuid()`（生成
//    一次性 `DataSource` 时同样设置 `uuidExtension: "pgcrypto"`），零扩展
//    依赖，2 处主键默认值全部替换，已重新生成验证产物一致。
// 2.【核对，未改动】两表字段逐一核对 `../modules/privacy/entities/audit-log.entity.ts`/
//    `../modules/privacy/entities/data-retention-config.entity.ts`，产物未包含
//    实体未声明的字段/表；`actorMemberId`/`targetMemberId` 均未生成外键约束，
//    与两实体文件头部注释"刻意不建 FK"的设计一致（`retention-cleanup.cron.ts`
//    写入的 `SYSTEM_ACTOR_MEMBER_ID` 全零占位 uuid 不要求真实存在于
//    `members` 表，建强 FK 会导致该占位值插入失败）。
// 3.【核对，未改动】索引：`audit_logs`（`idx_audit_logs_actor_created`
//    `(actorMemberId, createdAt)`、`idx_audit_logs_target_created`
//    `(targetMemberId, createdAt)`）、`data_retention_configs`
//    （`idx_data_retention_configs_category` 唯一索引 `(dataCategory)`）—— 与
//    实体 `@Index` 装饰器逐一对齐，命名亦一致（未使用 TypeORM 默认哈希索引名，
//    因两实体文件本身用 `@Index("显式名称", ...)` 语法固定了索引名）。
// 4.【核对，未改动】枚举类型三个（`audit_log_action_type_enum` 4 值、
//    `data_retention_category_enum` 3 值、`data_retention_cleanup_action_enum`
//    2 值）与《数据模型》§14.1/§14.2 逐字对齐。
// 5.【风格清理，无语义变化】自动生成产物中两条 `CREATE INDEX` 语句在表名与
//    括号之间多出一个空格（TypeORM 生成器已知格式瑕疵），手工清理为单空格，
//    与仓库其余迁移文件风格一致，不影响生成的 SQL 语义。
// 6.【设计决定，本迁移不做】`DataRetentionConfig` 首次种子行不在本迁移内
//    `INSERT`：`../modules/privacy/entities/data-retention-config.entity.ts`
//    头部注释明确"`retentionDays` 初值来自 `.env DATA_RETENTION_DAYS_TIMETABLE`
//    ……首次 seed 落在后续接入 `app.module.ts` 的集成任务"——初值必须读取
//    **部署时**的 `.env` 实际值（不同部署环境可能配置不同天数），而迁移文件
//    一旦提交即固定不变，无法感知每次部署的 `.env` 差异，故改在应用启动期
//    "ensure"（见 `../modules/privacy/retention-config-seed.service.ts`：仅当
//    `dataCategory='timetable'` 行不存在时才插入，插入后永不覆盖，语义等价于
//    "一次性种子"且比迁移内固定 `INSERT` 更贴合"读取部署时 .env 值"的要求）。
//    `conversation_record`/`business_record_archive` 两类目前无任何文档给出
//    明确初始 `retentionDays` 数值（仅 `timetable` 类在《架构》§7 登记了对应
//    `.env` 变量），按开发原则第5条"文档置信度原则"不得凭猜测填入具体天数，
//    本迁移与启动期 seed 均不为这两类插入默认行，留空由后台管理员通过
//    `PATCH /privacy/retention-config/:dataCategory`（`privacy.service.ts`
//    `updateRetentionConfig()` 已实现"不存在则创建"的 upsert 语义）按需配置；
//    此为待人工复核的开放问题，已在任务交付报告"迁移审查记录"一节登记。
// 7.【真实验证】已在本地 docker-compose `postgres:15` 容器（宿主机端口
//    5433，因本机 5432 端口已被其他项目容器占用而临时改映射，详见交付报告
//    "真实启动证据链"）上，从空库开始依次重放既有四个迁移后，真实执行本迁移
//    `up()`（2 条 `CREATE TYPE`（audit_logs 相关）+ 1 条 `CREATE TABLE` + 2 条
//    `CREATE INDEX`（audit_logs）+ 2 条 `CREATE TYPE`（data_retention_configs
//    相关）+ 1 条 `CREATE TABLE` + 1 条 `CREATE UNIQUE INDEX` 全部成功）与
//    `down()`（按依赖反序全部回滚成功，`\dt`/`\dT` 确认表与枚举类型已清空），
//    非仅静态审阅；验证记录见任务交付报告"真实启动证据链"一节。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreatePrivacyTables1783043076330 implements MigrationInterface {
  name = "CreatePrivacyTables1783043076330";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."audit_log_action_type_enum" AS ENUM('view_other_member_data', 'export_data', 'config_change', 'privilege_escalation_query')`,
    );
    await queryRunner.query(
      `CREATE TABLE "audit_logs" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "actorMemberId" uuid NOT NULL, "actionType" "public"."audit_log_action_type_enum" NOT NULL, "targetEntityType" character varying(100) NOT NULL, "targetEntityId" character varying(100) NOT NULL, "targetMemberId" uuid, "justification" character varying(255), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_1bb179d048bbc581caa3b013439" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_audit_logs_target_created" ON "audit_logs" ("targetMemberId", "createdAt") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_audit_logs_actor_created" ON "audit_logs" ("actorMemberId", "createdAt") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."data_retention_category_enum" AS ENUM('timetable', 'conversation_record', 'business_record_archive')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."data_retention_cleanup_action_enum" AS ENUM('anonymize', 'archive_only')`,
    );
    await queryRunner.query(
      `CREATE TABLE "data_retention_configs" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "dataCategory" "public"."data_retention_category_enum" NOT NULL, "retentionDays" integer NOT NULL, "cleanupAction" "public"."data_retention_cleanup_action_enum" NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_3f2c82f9a6836ccfa6e8fb0a011" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_data_retention_configs_category" ON "data_retention_configs" ("dataCategory") `,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."idx_data_retention_configs_category"`,
    );
    await queryRunner.query(`DROP TABLE "data_retention_configs"`);
    await queryRunner.query(
      `DROP TYPE "public"."data_retention_cleanup_action_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."data_retention_category_enum"`);
    await queryRunner.query(`DROP INDEX "public"."idx_audit_logs_actor_created"`);
    await queryRunner.query(
      `DROP INDEX "public"."idx_audit_logs_target_created"`,
    );
    await queryRunner.query(`DROP TABLE "audit_logs"`);
    await queryRunner.query(`DROP TYPE "public"."audit_log_action_type_enum"`);
  }
}
