// 手写/精简迁移 — `notification_rules`/`notification_records`/
// `escalation_records` 三表建表（T34 落地的
// `NotificationRule`/`NotificationRecord`/`EscalationRecord` 实体，见
// `../modules/notification/entities/`，《数据模型》§11.1/§11.2/§11.3）。
//
// 《行为纪律》§7 第3条要求：本文件由 `typeorm migration:generate`（对照本地
// 一次性 docker `postgres:15` 容器 `t34-verify-pg`，先重放既有五个迁移
// `1783017021716-create-org-timetable`/`1783020000000-create-task`/
// `1783025211867-create-invite-code`/`1783030000000-add-person-field-fk`/
// `1783043076330-create-privacy-tables` 得到"迁移前基线"，再用含全部
// `ALL_ENTITIES`(`../entities.ts`) 的 `data-source.ts` 生成 diff）自动生成
// 初稿后，经人工逐行审查，过程记录如下（完整记录另见任务交付报告"迁移审查
// 记录"一节）：
//
// 1.【修正】自动生成初稿默认使用 `uuid_generate_v4()`（需要 `uuid-ossp`
//    扩展）。审查后与既有先例（`1783043076330-create-privacy-tables.ts` 等）
//    保持一致，改用 Postgres 13+ 内置的 `gen_random_uuid()`，3 处主键默认值
//    全部替换。
// 2.【修正，关键】自动生成初稿把 `notification_channel_name_enum` 类型
//    `CREATE TYPE` 了两次——`NotificationRule.channelsInOrder` 与
//    `NotificationRecord.channel` 两个字段共享同一枚举类型
//    （`entities/notification-rule.entity.ts` 导出的
//    `NOTIFICATION_CHANNEL_NAMES` 常量），但 TypeORM diff 生成器按"每张表各自
//    声明一次同名 enum"的朴素逻辑各生成一条 `CREATE TYPE`，若原样提交会在
//    执行第二条 `CREATE TYPE` 时报"type already exists"。审查后合并为一条
//    （在 `notification_rules` 表创建前统一声明），`down()` 中对应地只保留
//    一条 `DROP TYPE`，且严格放在两张引用该类型的表都已 `DROP TABLE` 之后
//    （原始生成产物的 `down()` 把该 `DROP TYPE` 错误地排在
//    `notification_rules` 表被删除**之前**，会因"其余对象仍依赖该类型"报错，
//    审查时一并修正顺序）。
// 3.【核对，未改动】三表字段逐一核对
//    `../modules/notification/entities/{notification-rule,notification-record,
//    escalation-record}.entity.ts`，产物未包含实体未声明的字段/表；
//    `NotificationRecord.ruleId`/`recipientMemberId`、
//    `EscalationRecord.sourceTaskId`/`escalatedToMemberId` 四处外键约束与
//    实体 `@ManyToOne({ onDelete: ... })` 声明的级联策略逐一对齐
//    （`RESTRICT`/`RESTRICT`/`CASCADE`/`RESTRICT`），
//    `NotificationRecord.fallbackFromRecordId` 自引用外键为 `SET NULL`，
//    与实体声明一致。
// 4.【核对，未改动】索引：`notification_rules`
//    (`idx_notification_rules_trigger_event` 唯一索引)、`notification_records`
//    (`idx_notification_records_recipient_created`
//    `(recipientMemberId, createdAt)`、`idx_notification_records_channel_status`
//    `(channel, status)`)、`escalation_records`
//    (`idx_escalation_records_source` `(sourceTaskId, sourceType)`)——与
//    实体 `@Index` 装饰器逐一对齐，命名亦一致（显式命名，非 TypeORM 默认哈希
//    索引名）。
// 5.【风格清理，无语义变化】自动生成产物中多条 `CREATE INDEX` 语句在表名与
//    括号之间多出一个空格（TypeORM 生成器已知格式瑕疵，与
//    `1783043076330-create-privacy-tables.ts` 审查记录第5条同一问题），手工
//    清理为单空格；类名/`name` 字段也一并从生成器产出的非法标识符
//    （数字开头）改为合法类名 `CreateNotificationTables1783052000000`。
// 6.【真实验证】已在本地 docker `postgres:15` 容器（`t34-verify-pg`，宿主机
//    临时端口 5470，因 5432-5436 段与本机/其余并行任务容器保留冲突而避开，
//    验证完成后已 `docker rm -f` 清理）上，从"既有五个迁移已执行"的基线
//    开始，真实执行本迁移 `up()`（4 条 `CREATE TYPE` + 1 条
//    `CREATE TABLE`+1 条 `CREATE UNIQUE INDEX`（notification_rules）+ 1 条
//    `CREATE TYPE` + 1 条 `CREATE TABLE` + 2 条 `CREATE INDEX`
//    （notification_records）+ 1 条 `CREATE TYPE` + 1 条 `CREATE TABLE` +
//    1 条 `CREATE INDEX`（escalation_records）+ 5 条 `ALTER TABLE ADD
//    CONSTRAINT` 外键 全部成功）与 `down()`（按依赖反序全部回滚成功，
//    `\dt`/`\dT` 确认三张表与全部枚举类型已清空，且第2条修正后的顺序未再
//    出现"类型仍被依赖"报错），非仅静态审阅；验证记录见任务交付报告
//    "真实启动证据链"一节。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateNotificationTables1783052000000 implements MigrationInterface {
  name = "CreateNotificationTables1783052000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."notification_trigger_event_enum" AS ENUM('task_dispatched', 'task_accepted', 'task_due_soon', 'task_overdue', 'task_review', 'task_reassigned', 'task_rework', 'handoff', 'equipment_due', 'project_milestone', 'recruitment_result', 'duty_shift', 'daily_digest', 'remind_report_to_requester')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."notification_recipient_role_enum" AS ENUM('assignee', 'creator', 'department_head', 'chair', 'instructor', 'project_leader', 'equipment_manager')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."notification_channel_name_enum" AS ENUM('feishu', 'dingtalk', 'wecom', 'in_app', 'sms', 'email')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."notification_aggregation_mode_enum" AS ENUM('realtime', 'daily_digest')`,
    );
    await queryRunner.query(
      `CREATE TABLE "notification_rules" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "triggerEvent" "public"."notification_trigger_event_enum" NOT NULL, "recipientRoleScope" "public"."notification_recipient_role_enum" array NOT NULL, "channelsInOrder" "public"."notification_channel_name_enum" array NOT NULL, "quietHoursRespected" boolean NOT NULL DEFAULT true, "aggregationMode" "public"."notification_aggregation_mode_enum" NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_eb87ba4f7f01eabf003fcf4e65c" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_notification_rules_trigger_event" ON "notification_rules" ("triggerEvent")`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."notification_record_status_enum" AS ENUM('pending', 'sent', 'delivered', 'failed', 'escalated_to_email')`,
    );
    await queryRunner.query(
      `CREATE TABLE "notification_records" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "ruleId" uuid NOT NULL, "recipientMemberId" uuid NOT NULL, "channel" "public"."notification_channel_name_enum" NOT NULL, "content" text NOT NULL, "status" "public"."notification_record_status_enum" NOT NULL DEFAULT 'pending', "failureReason" character varying(500), "fallbackFromRecordId" uuid, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_d61a23fc30d72aed25034a23cc3" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_notification_records_recipient_created" ON "notification_records" ("recipientMemberId", "createdAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_notification_records_channel_status" ON "notification_records" ("channel", "status")`,
    );

    await queryRunner.query(
      `CREATE TYPE "public"."escalation_source_type_enum" AS ENUM('task_response_timeout', 'creative_video_dual_review_timeout')`,
    );
    await queryRunner.query(
      `CREATE TABLE "escalation_records" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "sourceType" "public"."escalation_source_type_enum" NOT NULL, "sourceTaskId" uuid NOT NULL, "thresholdHours" integer NOT NULL, "triggeredAt" TIMESTAMP WITH TIME ZONE NOT NULL, "escalatedToMemberId" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_195f5eb50488ee9bea2a0aae2e1" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_escalation_records_source" ON "escalation_records" ("sourceTaskId", "sourceType")`,
    );

    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD CONSTRAINT "FK_7e8bb3459fdffd188da3836a6f7" FOREIGN KEY ("ruleId") REFERENCES "notification_rules"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD CONSTRAINT "FK_1d241ffcf21638a9595f4afedff" FOREIGN KEY ("recipientMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" ADD CONSTRAINT "FK_7b08138fb3fe85084471b9eee97" FOREIGN KEY ("fallbackFromRecordId") REFERENCES "notification_records"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "escalation_records" ADD CONSTRAINT "FK_1cf06f95ebecc52c1fc47e79b0c" FOREIGN KEY ("sourceTaskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "escalation_records" ADD CONSTRAINT "FK_908487d0b462c2266264705d20a" FOREIGN KEY ("escalatedToMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "escalation_records" DROP CONSTRAINT "FK_908487d0b462c2266264705d20a"`,
    );
    await queryRunner.query(
      `ALTER TABLE "escalation_records" DROP CONSTRAINT "FK_1cf06f95ebecc52c1fc47e79b0c"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" DROP CONSTRAINT "FK_7b08138fb3fe85084471b9eee97"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" DROP CONSTRAINT "FK_1d241ffcf21638a9595f4afedff"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notification_records" DROP CONSTRAINT "FK_7e8bb3459fdffd188da3836a6f7"`,
    );

    await queryRunner.query(`DROP INDEX "public"."idx_escalation_records_source"`);
    await queryRunner.query(`DROP TABLE "escalation_records"`);
    await queryRunner.query(`DROP TYPE "public"."escalation_source_type_enum"`);

    await queryRunner.query(
      `DROP INDEX "public"."idx_notification_records_channel_status"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_notification_records_recipient_created"`,
    );
    await queryRunner.query(`DROP TABLE "notification_records"`);
    await queryRunner.query(`DROP TYPE "public"."notification_record_status_enum"`);

    await queryRunner.query(
      `DROP INDEX "public"."idx_notification_rules_trigger_event"`,
    );
    await queryRunner.query(`DROP TABLE "notification_rules"`);
    await queryRunner.query(`DROP TYPE "public"."notification_aggregation_mode_enum"`);
    // `notification_channel_name_enum` 被两张表（`notification_rules
    // .channelsInOrder`/`notification_records.channel`）共用，必须在两张表
    // 都已 `DROP TABLE` 之后才能 `DROP TYPE`（审查记录第2条修正点）。
    await queryRunner.query(`DROP TYPE "public"."notification_channel_name_enum"`);
    await queryRunner.query(`DROP TYPE "public"."notification_recipient_role_enum"`);
    await queryRunner.query(`DROP TYPE "public"."notification_trigger_event_enum"`);
  }
}
