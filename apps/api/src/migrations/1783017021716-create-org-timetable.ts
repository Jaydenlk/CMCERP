// 手写/精简迁移 — org + timetable 七实体建表（《数据模型》§2/§3）。
//
// 《行为纪律》§7第3条要求：本文件由 `typeorm migration:generate`（对照本地
// docker-compose postgres:15 空库 vs. 本任务七个 entity）自动生成初稿后，
// 经人工逐行审查并精简/修正，过程记录如下（完整记录另见任务交付报告）：
//
// 1. 【修正】原始产物对 7 张表的 uuid 主键默认值均使用
//    `DEFAULT uuid_generate_v4()`（依赖 `uuid-ossp` 扩展，需额外
//    `CREATE EXTENSION`，本迁移未显式包含该语句，存在"在从未预装该扩展的全新
//    数据库上执行会在插入时报错"的风险）。审查后改为 Postgres 13+ 内置的
//    `gen_random_uuid()`（生成 DataSource 时设置 `uuidExtension: "pgcrypto"`
//    使 TypeORM 直接产出该函数），零扩展依赖，7 处全部替换，已在本地
//    docker-compose postgres:15 空库上重新执行 `migration:generate` 验证产物
//    一致。
// 2. 【核对，未改动】7 张表字段逐一核对《数据模型》§2.1/§2.2/§2.3/§2.4/
//    §3.1/§3.2/§3.3 字段表，未发现自动生成 SQL 包含文档未登记的字段/表。
// 3. 【核对，未改动】索引：`members`（studentId 唯一、phone 唯一、status 单列、
//    (department,status) 复合）、`member_skills`（(memberId,skillCategory,
//    skillTag) 唯一复合）、`role_assignments`（(memberId,roleType,endedAt)
//    复合）、`im_account_bindings`（(imChannel,imUserId) 唯一、
//    (memberId,imChannel) 唯一）、`timetable_slots`
//    （(memberId,weekday,startHour,endHour) 复合）、`availability_overrides`
//    （(memberId,startAt,endAt) 复合）——与《数据模型》各表"索引要点"逐条对齐；
//    `timetable_submissions` 文档未登记索引要点，产物亦未包含，一致。
// 4. 【核对，未改动】CHECK 约束：`timetable_slots`
//    （startHour 0-23、endHour 1-24、endHour>startHour）、
//    `availability_overrides`（endAt>startAt）——对应字段表"约束"列的数值型
//    结构性约束，已落地为 DB 级 CHECK。跨字段条件必填规则（如
//    `authProvider='invite_code'` 时 `passwordHash` 必填、
//    `status='departed'` 时 `departedAt` 必填等）审查后判定为业务层校验职责
//    （落在后续 auth/org 服务层任务），不在本迁移引入额外 CHECK，避免与后续
//    任务的服务层校验产生重复/不一致的双重实现。
// 5. 【核对，未改动】外键：全部 `memberId` 外键均为 `ON DELETE CASCADE`
//    （`Member` 依业务规则永不硬删除，仅走 `status='departed'` 软状态机，
//    CASCADE 为防孤儿行的防御性默认值，各表一致）；`RoleAssignment
//    .scopeProjectId`/`AvailabilityOverride.sourceTaskId` 未建外键，因
//    `Project`（T19）/`Task`（T11）实体尚未落地，与实体文件注释一致，留待对应
//    任务补充。
// 6. 【真实验证】已在本地 docker-compose `postgres:15` 容器上真实执行
//    `up()`（`CREATE TYPE`/`CREATE TABLE`/`CREATE INDEX`/`ALTER TABLE ADD
//    CONSTRAINT` 全部成功）与 `down()`（按依赖反序全部回滚，`\dt`/`\dT`
//    确认表与枚举类型已清空），非仅静态审阅。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateOrgTimetable1783017021716 implements MigrationInterface {
  name = "CreateOrgTimetable1783017021716";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."member_skill_category_enum" AS ENUM('photography', 'videography', 'postproduction')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."member_skill_tag_enum" AS ENUM('人像', '活动跟拍', '纪实', '风光', '产品', '证件合影', '采访', '延时', '航拍', 'Vlog', '直播导播', '修图', '调色', '剪辑', '字幕', '动效包装', '音频')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."member_skill_proficiency_enum" AS ENUM('novice', 'skilled', 'expert')`,
    );
    await queryRunner.query(
      `CREATE TABLE "member_skills" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "memberId" uuid NOT NULL, "skillCategory" "public"."member_skill_category_enum" NOT NULL, "skillTag" "public"."member_skill_tag_enum" NOT NULL, "proficiency" "public"."member_skill_proficiency_enum" NOT NULL, "equipmentProficiencyTags" text array, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_ccdb318e380a0217e10a248775a" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_member_skills_unique_tag" ON "member_skills" ("memberId", "skillCategory", "skillTag") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."role_assignment_type_enum" AS ENUM('project_leader', 'equipment_manager', 'system_admin')`,
    );
    await queryRunner.query(
      `CREATE TABLE "role_assignments" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "memberId" uuid NOT NULL, "roleType" "public"."role_assignment_type_enum" NOT NULL, "scopeProjectId" uuid, "assignedByMemberId" uuid NOT NULL, "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL, "endedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_fc2df9835ac1d2a34839f113783" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_role_assignments_current" ON "role_assignments" ("memberId", "roleType", "endedAt") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."im_account_channel_enum" AS ENUM('feishu', 'dingtalk', 'wecom')`,
    );
    await queryRunner.query(
      `CREATE TABLE "im_account_bindings" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "memberId" uuid NOT NULL, "imChannel" "public"."im_account_channel_enum" NOT NULL, "imUserId" character varying(150) NOT NULL, "isPrimary" boolean NOT NULL DEFAULT false, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_eb51a0c787ff1c1360dc57bbab7" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_im_bindings_member_channel" ON "im_account_bindings" ("memberId", "imChannel") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_im_bindings_channel_user" ON "im_account_bindings" ("imChannel", "imUserId") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."member_department_enum" AS ENUM('photo', 'video')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."member_base_role_enum" AS ENUM('instructor', 'chair', 'department_head', 'staff')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."member_status_enum" AS ENUM('active', 'on_leave', 'dormant', 'departed')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."member_auth_provider_enum" AS ENUM('feishu_oauth', 'invite_code')`,
    );
    await queryRunner.query(
      `CREATE TABLE "members" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "name" character varying(100) NOT NULL, "studentId" character varying(50) NOT NULL, "grade" character varying(50) NOT NULL, "major" character varying(100), "phone" character varying(20) NOT NULL, "email" character varying(150), "department" "public"."member_department_enum" NOT NULL, "baseRole" "public"."member_base_role_enum" NOT NULL, "status" "public"."member_status_enum" NOT NULL DEFAULT 'active', "authProvider" "public"."member_auth_provider_enum" NOT NULL, "passwordHash" character varying(255), "departedAt" TIMESTAMP WITH TIME ZONE, "retentionArchivedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_0924ee0b44c42315213c3e5e3b2" UNIQUE ("studentId"), CONSTRAINT "UQ_090c60f7851c98387ce3e1995ef" UNIQUE ("phone"), CONSTRAINT "PK_28b53062261b996d9c99fa12404" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_members_student_id" ON "members" ("studentId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_members_phone" ON "members" ("phone") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_members_status" ON "members" ("status") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_members_department_status" ON "members" ("department", "status") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."timetable_submit_channel_enum" AS ENUM('bot_ocr', 'dept_head_fill', 'project_leader_fill', 'admin_fill')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."timetable_confirm_status_enum" AS ENUM('pending_confirmation', 'confirmed', 'flagged_incorrect', 'corrected')`,
    );
    await queryRunner.query(
      `CREATE TABLE "timetable_submissions" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "memberId" uuid NOT NULL, "submitChannel" "public"."timetable_submit_channel_enum" NOT NULL, "submittedByMemberId" uuid NOT NULL, "rawImageAttachment" text array, "ocrRawResult" jsonb, "confirmStatus" "public"."timetable_confirm_status_enum" NOT NULL DEFAULT 'pending_confirmation', "confirmedByMemberId" uuid, "confirmedAt" TIMESTAMP WITH TIME ZONE, "correctionNote" text, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_1ed2cf0769212276f1983a67837" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."timetable_weekday_enum" AS ENUM('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."timetable_busy_type_enum" AS ENUM('class', 'unavailable_other')`,
    );
    await queryRunner.query(
      `CREATE TABLE "timetable_slots" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "memberId" uuid NOT NULL, "submissionId" uuid NOT NULL, "weekday" "public"."timetable_weekday_enum" NOT NULL, "startHour" smallint NOT NULL, "endHour" smallint NOT NULL, "busyType" "public"."timetable_busy_type_enum" NOT NULL, "label" character varying(100), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "chk_timetable_slots_end_after_start" CHECK ("endHour" > "startHour"), CONSTRAINT "chk_timetable_slots_end_hour_range" CHECK ("endHour" >= 1 AND "endHour" <= 24), CONSTRAINT "chk_timetable_slots_start_hour_range" CHECK ("startHour" >= 0 AND "startHour" <= 23), CONSTRAINT "PK_b2253a56b9d36d00f84aff7efcc" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_timetable_slots_conflict_lookup" ON "timetable_slots" ("memberId", "weekday", "startHour", "endHour") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."availability_override_type_enum" AS ENUM('leave', 'ad_hoc_schedule_change', 'task_occupied')`,
    );
    await queryRunner.query(
      `CREATE TABLE "availability_overrides" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "memberId" uuid NOT NULL, "overrideType" "public"."availability_override_type_enum" NOT NULL, "startAt" TIMESTAMP WITH TIME ZONE NOT NULL, "endAt" TIMESTAMP WITH TIME ZONE NOT NULL, "sourceTaskId" uuid, "note" character varying(200), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "chk_availability_overrides_end_after_start" CHECK ("endAt" > "startAt"), CONSTRAINT "PK_6538072d7a05f95e5c1444a10ba" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_availability_overrides_lookup" ON "availability_overrides" ("memberId", "startAt", "endAt") `,
    );
    await queryRunner.query(
      `ALTER TABLE "member_skills" ADD CONSTRAINT "FK_e5c694c59d6804632cce5009faf" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "role_assignments" ADD CONSTRAINT "FK_ccc9bc0617ce633c886409b3217" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "im_account_bindings" ADD CONSTRAINT "FK_79ed7f3430b87d90c59f3d17b71" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "timetable_submissions" ADD CONSTRAINT "FK_d6270f1a7fe9e1ea58a93ccb285" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "timetable_slots" ADD CONSTRAINT "FK_c42469058b5c8be800833089375" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "timetable_slots" ADD CONSTRAINT "FK_3f39f28897ac369510094a633cf" FOREIGN KEY ("submissionId") REFERENCES "timetable_submissions"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "availability_overrides" ADD CONSTRAINT "FK_9205e95bf49f353f09ffd231545" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "availability_overrides" DROP CONSTRAINT "FK_9205e95bf49f353f09ffd231545"`,
    );
    await queryRunner.query(
      `ALTER TABLE "timetable_slots" DROP CONSTRAINT "FK_3f39f28897ac369510094a633cf"`,
    );
    await queryRunner.query(
      `ALTER TABLE "timetable_slots" DROP CONSTRAINT "FK_c42469058b5c8be800833089375"`,
    );
    await queryRunner.query(
      `ALTER TABLE "timetable_submissions" DROP CONSTRAINT "FK_d6270f1a7fe9e1ea58a93ccb285"`,
    );
    await queryRunner.query(
      `ALTER TABLE "im_account_bindings" DROP CONSTRAINT "FK_79ed7f3430b87d90c59f3d17b71"`,
    );
    await queryRunner.query(
      `ALTER TABLE "role_assignments" DROP CONSTRAINT "FK_ccc9bc0617ce633c886409b3217"`,
    );
    await queryRunner.query(
      `ALTER TABLE "member_skills" DROP CONSTRAINT "FK_e5c694c59d6804632cce5009faf"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_availability_overrides_lookup"`,
    );
    await queryRunner.query(`DROP TABLE "availability_overrides"`);
    await queryRunner.query(
      `DROP TYPE "public"."availability_override_type_enum"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_timetable_slots_conflict_lookup"`,
    );
    await queryRunner.query(`DROP TABLE "timetable_slots"`);
    await queryRunner.query(`DROP TYPE "public"."timetable_busy_type_enum"`);
    await queryRunner.query(`DROP TYPE "public"."timetable_weekday_enum"`);
    await queryRunner.query(`DROP TABLE "timetable_submissions"`);
    await queryRunner.query(
      `DROP TYPE "public"."timetable_confirm_status_enum"`,
    );
    await queryRunner.query(
      `DROP TYPE "public"."timetable_submit_channel_enum"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_members_department_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_members_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_members_phone"`);
    await queryRunner.query(`DROP INDEX "public"."idx_members_student_id"`);
    await queryRunner.query(`DROP TABLE "members"`);
    await queryRunner.query(`DROP TYPE "public"."member_auth_provider_enum"`);
    await queryRunner.query(`DROP TYPE "public"."member_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."member_base_role_enum"`);
    await queryRunner.query(`DROP TYPE "public"."member_department_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."idx_im_bindings_channel_user"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_im_bindings_member_channel"`,
    );
    await queryRunner.query(`DROP TABLE "im_account_bindings"`);
    await queryRunner.query(`DROP TYPE "public"."im_account_channel_enum"`);
    await queryRunner.query(
      `DROP INDEX "public"."idx_role_assignments_current"`,
    );
    await queryRunner.query(`DROP TABLE "role_assignments"`);
    await queryRunner.query(`DROP TYPE "public"."role_assignment_type_enum"`);
    await queryRunner.query(`DROP INDEX "public"."idx_member_skills_unique_tag"`);
    await queryRunner.query(`DROP TABLE "member_skills"`);
    await queryRunner.query(
      `DROP TYPE "public"."member_skill_proficiency_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."member_skill_tag_enum"`);
    await queryRunner.query(`DROP TYPE "public"."member_skill_category_enum"`);
  }
}
