// 手写/精简迁移 — `handoff_packets` + `holding_trace_records` 两表建表
// （T16 落地的 `HandoffPacket`/`HoldingTraceRecord` 实体，见
// `../modules/handoff/entities/`，《数据模型》§5.1/§5.2）。
//
// 《行为纪律》§7第3条要求：本文件由 `typeorm`（经 `DataSource.driver
// .createSchemaBuilder().log()`，等价于 `migration:generate` 内部机制，
// 本仓库 `migration:*` 脚本未接线 `generate` 命令，理由见
// `../data-source.ts`/`../scripts/migrate.js` 头部注释——手写替代方案与
// `1783043076330-create-privacy-tables.ts` 头部注释所述一致）对照本地
// docker-compose 外一次性 `postgres:15` 容器（宿主机临时端口 5442，用后已
// 清理，避开 5432/5433/5434 避免与并行任务冲突，详见交付报告"真实启动
// 证据链"），先重放既有五个迁移
// `1783017021716-create-org-timetable`/`1783020000000-create-task`/
// `1783025211867-create-invite-code`/`1783030000000-add-person-field-fk`/
// `1783043076330-create-privacy-tables` 得到"迁移前基线"，再用当前
// `../entities.ts`（`ALL_ENTITIES`，已含本任务新增两实体）生成 diff 自动
// 产出初稿后，经人工逐行审查，过程记录如下（完整记录另见任务交付报告
// "迁移审查记录"一节）：
//
// 1.【修正】自动生成初稿 `id` 主键默认值为 `uuid_generate_v4()`（需要
//    `uuid-ossp` 扩展）。与既有先例（`1783043076330-create-privacy-tables.ts`
//    同一审查条目）保持一致，改用 Postgres 13+ 内置的 `gen_random_uuid()`，
//    零扩展依赖，2 处主键默认值全部替换。
// 2.【修正，关键】自动生成初稿的 `down()` 顺序不安全：原始 diff 输出把
//    `DROP TABLE "handoff_packets"` 排在 `holding_trace_records
//    .relatedHandoffPacketId -> handoff_packets` 外键约束仍存在时执行，
//    真实回放会因"其他对象依赖该表"报错失败。已手工重排为严格反向于
//    `up()` 的顺序：先删全部外键约束（含 `holding_trace_records` 指向
//    `handoff_packets` 的外键），再删索引，最后按依赖方向删表
//    （`holding_trace_records` 先于 `handoff_packets`，因前者持有指向
//    后者的外键）。已在本地容器真实执行 `down()` 验证顺序修正有效
//    （见下方第 6 条真实验证记录）。
// 3.【核对，未改动】两表字段逐一核对
//    `../modules/handoff/entities/handoff-packet.entity.ts`/
//    `../modules/handoff/entities/holding-trace-record.entity.ts`，产物未
//    包含实体未声明的字段/表；`handoffStage`/`stageLabel` 按《数据模型》
//    §5.1/§5.2 字面类型 TXT-S 落地为 `character varying`，未生成 pg 枚举
//    类型（与 `task_status_enum` 等 ENUM-1 字段的处理刻意不同，因数据模型
//    原文本身把这两个字段定为单行文本而非单选）。
// 4.【核对，未改动】索引：`handoff_packets`（`idx_handoff_packets_task_created`
//    `(taskId, createdAt)`）、`holding_trace_records`
//    （`idx_holding_trace_records_task_start` `(taskId, startAt)`）——与
//    实体 `@Index` 装饰器逐一对齐，命名亦一致。
// 5.【核对，未改动】外键：`handoff_packets.taskId -> tasks`（CASCADE）、
//    `handoff_packets.fromMemberId`/`toMemberId -> members`（RESTRICT）、
//    `holding_trace_records.taskId -> tasks`（CASCADE）、
//    `holding_trace_records.holderMemberId -> members`（RESTRICT）、
//    `holding_trace_records.relatedHandoffPacketId -> handoff_packets`
//    （RESTRICT，选填）——与两实体 `@ManyToOne({ onDelete })` 声明逐一对齐。
// 6.【真实验证】已在本地一次性 `postgres:15` 容器（宿主机端口 5442）上，从
//    重放既有五个迁移后的基线开始，真实执行本迁移 `up()`（2 条
//    `CREATE TABLE` + 2 条 `CREATE INDEX` + 6 条 `ALTER TABLE ADD
//    CONSTRAINT` 全部成功，`\d handoff_packets`/`\d holding_trace_records`
//    确认字段/索引/外键与实体定义一致）与修正顺序后的 `down()`（6 条
//    `ALTER TABLE DROP CONSTRAINT` + 2 条 `DROP INDEX` + 2 条
//    `DROP TABLE` 全部成功，`\dt` 确认两表已清空、其余既有表不受影响），
//    非仅静态审阅；验证记录见任务交付报告"真实启动证据链"一节。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateHandoff1783050160000 implements MigrationInterface {
  name = "CreateHandoff1783050160000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "handoff_packets" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "taskId" uuid NOT NULL, "fromMemberId" uuid NOT NULL, "toMemberId" uuid NOT NULL, "handoffStage" character varying(50) NOT NULL, "progressSummary" text NOT NULL, "materialLocationUrl" character varying(500) NOT NULL, "completedSummary" text NOT NULL, "remainingSummary" text NOT NULL, "notesAndPitfalls" text, "generatedByBotActionLogId" uuid, "pushedAt" TIMESTAMP WITH TIME ZONE NOT NULL, "acknowledgedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_f166c3f7089098ab96cf46c6eff" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_handoff_packets_task_created" ON "handoff_packets" ("taskId", "createdAt")`,
    );
    await queryRunner.query(
      `CREATE TABLE "holding_trace_records" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "taskId" uuid NOT NULL, "holderMemberId" uuid NOT NULL, "stageLabel" character varying(50) NOT NULL, "startAt" TIMESTAMP WITH TIME ZONE NOT NULL, "endAt" TIMESTAMP WITH TIME ZONE, "relatedHandoffPacketId" uuid, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_b2569a2e5acce9663c246f60d16" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_holding_trace_records_task_start" ON "holding_trace_records" ("taskId", "startAt")`,
    );
    await queryRunner.query(
      `ALTER TABLE "handoff_packets" ADD CONSTRAINT "FK_99f210f844617a0230e76e0259a" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "handoff_packets" ADD CONSTRAINT "FK_a76c12dce4df22cf24d3bd2fb4b" FOREIGN KEY ("fromMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "handoff_packets" ADD CONSTRAINT "FK_3e5121acca33fbc7c50ea9e0b8d" FOREIGN KEY ("toMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "holding_trace_records" ADD CONSTRAINT "FK_c7ee3ceb279d00532dcb00b7098" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "holding_trace_records" ADD CONSTRAINT "FK_2f85b85a71c1e59839639bec23e" FOREIGN KEY ("holderMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "holding_trace_records" ADD CONSTRAINT "FK_903f41802b82844654335696a92" FOREIGN KEY ("relatedHandoffPacketId") REFERENCES "handoff_packets"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 严格反向于 up()：先删外键约束（含 holding_trace_records 指向
    // handoff_packets 的外键，必须先于该表被删），再删索引，最后按依赖
    // 方向删表（holding_trace_records 先于 handoff_packets）。
    await queryRunner.query(
      `ALTER TABLE "holding_trace_records" DROP CONSTRAINT "FK_903f41802b82844654335696a92"`,
    );
    await queryRunner.query(
      `ALTER TABLE "holding_trace_records" DROP CONSTRAINT "FK_2f85b85a71c1e59839639bec23e"`,
    );
    await queryRunner.query(
      `ALTER TABLE "holding_trace_records" DROP CONSTRAINT "FK_c7ee3ceb279d00532dcb00b7098"`,
    );
    await queryRunner.query(
      `ALTER TABLE "handoff_packets" DROP CONSTRAINT "FK_3e5121acca33fbc7c50ea9e0b8d"`,
    );
    await queryRunner.query(
      `ALTER TABLE "handoff_packets" DROP CONSTRAINT "FK_a76c12dce4df22cf24d3bd2fb4b"`,
    );
    await queryRunner.query(
      `ALTER TABLE "handoff_packets" DROP CONSTRAINT "FK_99f210f844617a0230e76e0259a"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_holding_trace_records_task_start"`,
    );
    await queryRunner.query(`DROP TABLE "holding_trace_records"`);
    await queryRunner.query(
      `DROP INDEX "public"."idx_handoff_packets_task_created"`,
    );
    await queryRunner.query(`DROP TABLE "handoff_packets"`);
  }
}
