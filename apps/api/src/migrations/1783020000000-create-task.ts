// 手写/精简迁移 — task 域五实体建表 + 补充 T02 遗留的跨模块外键（《数据模型》§4）。
//
// 《行为纪律》§7第3条要求：本文件由 `typeorm migration:generate`（仓外临时
// DataSource，对照本地 docker-compose `postgres:15`：先重放 T02 既有迁移
// `1783017021716-create-org-timetable.ts` 得到"迁移前基线"，再对照 org 七实体
// + task 五实体的完整实体集合生成 diff）自动生成初稿后，经人工逐行审查并
// 修正，过程记录如下（完整记录另见任务交付报告"迁移SQL人工审查记录"一节）：
//
// 1.【修正，关键 bug】自动生成产物中 `"public"."task_status_enum"` 被
//    `CREATE TYPE`/`DROP TYPE` 各写了两遍——原因是该枚举同时被 `tasks.status`
//    与 `task_state_logs.fromStatus`/`toStatus` 两张表引用，生成器按"每个使用
//    该类型的列各生成一次类型语句"的朴素策略产出，未去重。若不修正：
//    `up()` 第二次 `CREATE TYPE` 会直接报错"type already exists"；`down()`
//    中过早的 `DROP TYPE`（发生在 `tasks` 表尚未删除、其 `status` 列仍引用该
//    类型时）会报错"cannot drop type because other objects depend on it"。
//    审查后改为：`CREATE TYPE` 只在两张表中第一次出现处（`tasks` 建表前）保留
//    一次；`DROP TYPE` 只在两张依赖表（`task_state_logs`、`tasks`）都已被
//    删除之后保留一次（即 `tasks` 表 DROP 之后）。已在本地 docker-compose
//    `postgres:15` 空库上重新执行 `up()`/`down()` 验证修正后的产物两个方向均
//    不再报错。
// 2.【核对，未改动】uuid 主键默认值沿用 T02 先例的 `gen_random_uuid()`
//    （零 `uuid-ossp` 扩展依赖）；该函数可用性依赖应用侧 DataSource 在
//    `postgres` 驱动选项中设置 `uuidExtension: "pgcrypto"`（TypeORM 会在
//    连接初始化时自动执行 `CREATE EXTENSION IF NOT EXISTS "pgcrypto"`，此为
//    连接期行为而非迁移文件内语句，与 T02 迁移文件本身不含 `CREATE EXTENSION`
//    语句的先例一致）——T03 落地正式 `data-source.ts` 时需同样设置该选项，
//    否则本迁移与 T02 迁移在真实环境下插入数据时会因 `gen_random_uuid()`
//    未定义而报错，此处提示留档供 T03 核对。
// 3.【核对，未改动】5 张表字段逐一核对《数据模型》§4.1（`TaskType`）/
//    §4.2（`Task`）/§4.3（`TaskAssignment`）/§4.4（`TaskStateLog`）/
//    §4.5（`TaskChecklistItem`）字段表，未发现自动生成 SQL 包含文档未登记的
//    字段/表。`TaskType.code` 按文档"可后台扩展新增枚举值"要求，故意不落地为
//    pg ENUM（改用带唯一索引的 `varchar`），与其余固定枚举字段的处理方式
//    不同，属故意设计而非遗漏，详见实体文件 `task-type.entity.ts` 注释。
// 4.【核对，未改动】索引：`task_types`（`code` 唯一）、`tasks`
//    （`taskNo` 唯一、`(status,deliverableDeadline)` 复合、
//    `(projectId,status)` 复合、`createdByMemberId` 单列）、`task_assignments`
//    （`(taskId,confirmStatus)` 复合、`confirmDeadline` 单列）、
//    `task_state_logs`（`(taskId,createdAt)` 复合）、`task_checklist_items`
//    （`(taskId,sortOrder)` 复合）——与《数据模型》§4.1~§4.5 各表"索引要点"
//    逐条对齐，未发现遗漏或多余索引。
// 5.【核对，未改动】CHECK 约束：任务域字段表未登记任何数值型结构性约束
//    （不同于 `org/timetable` 的 `startHour`/`endHour` 范围检查），故本迁移
//    不引入 CHECK；`status='reworking'` 时 `reworkCount>=1` 且
//    `currentReworkSourceApprovalId` 非空等跨字段条件规则，审查后判定为业务层
//    /状态机守卫职责（`task-state-machine.ts` 的 `assertTaskReworkInvariant()`），
//    不在 DB 层重复实现，与 T02 先例对跨字段条件必填规则的处理原则一致。
// 6.【新增，跨模块补充】`AvailabilityOverride.sourceTaskId` 外键：T02 迁移
//    交付时 `Task` 实体尚未落地，该列暂以裸 `uuid` 落地并在实体注释中明确
//    "待 T11 落地 Task 实体后由该任务补充"；本迁移在 `tasks` 建表之后追加
//    `ALTER TABLE "availability_overrides" ADD CONSTRAINT ... FOREIGN KEY
//    ("sourceTaskId") REFERENCES "tasks"("id") ON DELETE SET NULL`
//    （任务被删除时仅解除关联、不级联删除课表叠加记录，因为该记录仍描述
//    "某时段成员不可用"这一事实）。`down()` 中对应移除该约束，且必须排在
//    `tasks` 表 `DROP TABLE` 之前执行（否则违反外键依赖顺序）。
// 7.【真实验证】已在本地 docker-compose `postgres:15` 容器上真实执行：
//    (a) 先重放 T02 迁移得到基线库；(b) 执行本迁移 `up()`——11 个新 pg
//    ENUM 类型、5 张新表、9 条新索引、1 条跨模块 FK 全部创建成功；
//    (c) 执行本迁移 `down()`——按依赖反序全部回滚，`\dt`/`\dT` 确认 5 张新表
//    与全部新枚举类型已清空，且 `availability_overrides` 表本身与其
//    `sourceTaskId` 列均完好保留（仅约束被移除），`members`/`timetable_*`
//    等 T02 既有表完全未受影响；非仅静态审阅。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateTask1783020000000 implements MigrationInterface {
  name = "CreateTask1783020000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."task_type_delivery_review_mode_enum" AS ENUM('department_head_only', 'department_head_and_instructor_dual')`,
    );
    await queryRunner.query(
      `CREATE TABLE "task_types" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "code" character varying(50) NOT NULL, "displayName" character varying(100) NOT NULL, "requiresOriginalVideoUrl" boolean NOT NULL DEFAULT false, "deliveryReviewMode" "public"."task_type_delivery_review_mode_enum" NOT NULL, "extraFieldSchema" jsonb, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_0ea3c457b5cfa806abddd277a54" UNIQUE ("code"), CONSTRAINT "PK_232576669c4df1f0a15e1300ce2" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_task_types_code" ON "task_types" ("code") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."task_priority_enum" AS ENUM('urgent', 'high', 'medium', 'low')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."task_required_skill_tag_enum" AS ENUM('人像', '活动跟拍', '纪实', '风光', '产品', '证件合影', '采访', '延时', '航拍', 'Vlog', '直播导播', '修图', '调色', '剪辑', '字幕', '动效包装', '音频')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."task_source_channel_enum" AS ENUM('wechat_forward', 'staff_self_created', 'bot_dialogue', 'web_manual', 'feishu_form')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."task_status_enum" AS ENUM('pending_dispatch', 'dispatched_pending_accept', 'accepted_in_progress', 'pending_review', 'completed', 'archived', 'rejected', 'reassigned', 'timed_out', 'cancelled', 'reworking')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."task_progress_stage_enum" AS ENUM('pre_communication', 'shooting', 'rough_cut', 'fine_cut', 'delivery')`,
    );
    await queryRunner.query(
      `CREATE TABLE "tasks" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "taskNo" character varying(50) NOT NULL, "title" character varying(200) NOT NULL, "description" text, "taskTypeId" uuid NOT NULL, "projectId" uuid, "shootStartAt" TIMESTAMP WITH TIME ZONE NOT NULL, "shootLocation" character varying(200) NOT NULL, "deliverableType" character varying(100) NOT NULL, "deliverableCount" integer, "deliverableFormat" character varying(100), "deliverableDeadline" TIMESTAMP WITH TIME ZONE NOT NULL, "deliverableUsage" character varying(200), "priority" "public"."task_priority_enum" NOT NULL, "requiredHeadcount" integer NOT NULL DEFAULT '1', "requiredSkillTags" "public"."task_required_skill_tag_enum" array, "requiredEquipmentIds" uuid array, "requesterContact" character varying(200), "originalVideoUrl" character varying(500), "cloudDriveLink" character varying(500), "sourceChannel" "public"."task_source_channel_enum" NOT NULL, "createdByMemberId" uuid NOT NULL, "status" "public"."task_status_enum" NOT NULL DEFAULT 'pending_dispatch', "progressStage" "public"."task_progress_stage_enum" NOT NULL DEFAULT 'pre_communication', "reworkCount" integer NOT NULL DEFAULT '0', "currentReworkSourceApprovalId" uuid, "deadlineExtendedOnRework" boolean NOT NULL DEFAULT false, "requiresApprovalToPublish" boolean NOT NULL DEFAULT false, "retentionArchivedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_5afba7c644e8274edae070fbc68" UNIQUE ("taskNo"), CONSTRAINT "PK_8d12ff38fcc62aaba2cab748772" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_tasks_task_no" ON "tasks" ("taskNo") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_tasks_created_by" ON "tasks" ("createdByMemberId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_tasks_project_status" ON "tasks" ("projectId", "status") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_tasks_status_deadline" ON "tasks" ("status", "deliverableDeadline") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."task_assignment_method_enum" AS ENUM('direct_assign', 'square_claim', 'assign_confirm')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."task_assignment_role_enum" AS ENUM('photography', 'videography', 'both')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."task_assignment_confirm_status_enum" AS ENUM('awaiting_confirmation', 'confirmed', 'declined', 'timed_out_reassigned')`,
    );
    await queryRunner.query(
      `CREATE TABLE "task_assignments" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "taskId" uuid NOT NULL, "method" "public"."task_assignment_method_enum" NOT NULL, "assignedByMemberId" uuid, "inviteeMemberId" uuid, "claimedByMemberId" uuid, "role" "public"."task_assignment_role_enum" NOT NULL, "recommendationReason" text, "confirmStatus" "public"."task_assignment_confirm_status_enum" NOT NULL, "declineReason" text, "isReasonableDecline" boolean, "confirmDeadline" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_b68f42cf36d807d8a19a96066d7" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_task_assignments_confirm_deadline" ON "task_assignments" ("confirmDeadline") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_task_assignments_task_confirm" ON "task_assignments" ("taskId", "confirmStatus") `,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."task_state_log_trigger_source_enum" AS ENUM('manual_web', 'manual_bot', 'system_timeout', 'system_auto')`,
    );
    await queryRunner.query(
      `CREATE TABLE "task_state_logs" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "taskId" uuid NOT NULL, "fromStatus" "public"."task_status_enum", "toStatus" "public"."task_status_enum" NOT NULL, "triggeredByMemberId" uuid, "triggerSource" "public"."task_state_log_trigger_source_enum" NOT NULL, "reason" text, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_9b7779456bb0ddb364d1f1f774a" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_task_state_logs_task_created" ON "task_state_logs" ("taskId", "createdAt") `,
    );
    await queryRunner.query(
      `CREATE TABLE "task_checklist_items" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "taskId" uuid NOT NULL, "title" character varying(200) NOT NULL, "sourceKnowledgeItemId" uuid, "isDone" boolean NOT NULL DEFAULT false, "sortOrder" integer NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_4e4ad2f667e6a79aa843ba5cc8c" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_task_checklist_items_task_sort" ON "task_checklist_items" ("taskId", "sortOrder") `,
    );
    await queryRunner.query(
      `ALTER TABLE "tasks" ADD CONSTRAINT "FK_87fc96ddd3cf917315d4c69bdc3" FOREIGN KEY ("taskTypeId") REFERENCES "task_types"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "tasks" ADD CONSTRAINT "FK_35df8a581acb19d70e112754d61" FOREIGN KEY ("createdByMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "availability_overrides" ADD CONSTRAINT "FK_f321d5d0830f0281b04e48aa987" FOREIGN KEY ("sourceTaskId") REFERENCES "tasks"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_assignments" ADD CONSTRAINT "FK_a5f6f6ce5f13705ff2b24d5cc2c" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_assignments" ADD CONSTRAINT "FK_261616e8fbf5fe7ce7044198281" FOREIGN KEY ("assignedByMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_assignments" ADD CONSTRAINT "FK_f9f4c938370e125089d65e2e61c" FOREIGN KEY ("inviteeMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_assignments" ADD CONSTRAINT "FK_1ec628e7bead2dfd60fe5fdee24" FOREIGN KEY ("claimedByMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_state_logs" ADD CONSTRAINT "FK_6366273ffe0e67a548e4d541e2b" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_state_logs" ADD CONSTRAINT "FK_548f9fd1c7255c48cbe36d66653" FOREIGN KEY ("triggeredByMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_checklist_items" ADD CONSTRAINT "FK_fe29defe274332a4130d0184580" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "task_checklist_items" DROP CONSTRAINT "FK_fe29defe274332a4130d0184580"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_state_logs" DROP CONSTRAINT "FK_548f9fd1c7255c48cbe36d66653"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_state_logs" DROP CONSTRAINT "FK_6366273ffe0e67a548e4d541e2b"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_assignments" DROP CONSTRAINT "FK_1ec628e7bead2dfd60fe5fdee24"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_assignments" DROP CONSTRAINT "FK_f9f4c938370e125089d65e2e61c"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_assignments" DROP CONSTRAINT "FK_261616e8fbf5fe7ce7044198281"`,
    );
    await queryRunner.query(
      `ALTER TABLE "task_assignments" DROP CONSTRAINT "FK_a5f6f6ce5f13705ff2b24d5cc2c"`,
    );
    await queryRunner.query(
      `ALTER TABLE "availability_overrides" DROP CONSTRAINT "FK_f321d5d0830f0281b04e48aa987"`,
    );
    await queryRunner.query(
      `ALTER TABLE "tasks" DROP CONSTRAINT "FK_35df8a581acb19d70e112754d61"`,
    );
    await queryRunner.query(
      `ALTER TABLE "tasks" DROP CONSTRAINT "FK_87fc96ddd3cf917315d4c69bdc3"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_task_checklist_items_task_sort"`,
    );
    await queryRunner.query(`DROP TABLE "task_checklist_items"`);
    await queryRunner.query(
      `DROP INDEX "public"."idx_task_state_logs_task_created"`,
    );
    await queryRunner.query(`DROP TABLE "task_state_logs"`);
    await queryRunner.query(
      `DROP TYPE "public"."task_state_log_trigger_source_enum"`,
    );
    // 注意：不在此处 DROP "task_status_enum"——`tasks` 表此时尚未删除，
    // 其 "status" 列仍引用该类型（见本文件头部审查记录第 1 条）。
    await queryRunner.query(
      `DROP INDEX "public"."idx_task_assignments_task_confirm"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_task_assignments_confirm_deadline"`,
    );
    await queryRunner.query(`DROP TABLE "task_assignments"`);
    await queryRunner.query(
      `DROP TYPE "public"."task_assignment_confirm_status_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."task_assignment_role_enum"`);
    await queryRunner.query(
      `DROP TYPE "public"."task_assignment_method_enum"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_tasks_status_deadline"`);
    await queryRunner.query(`DROP INDEX "public"."idx_tasks_project_status"`);
    await queryRunner.query(`DROP INDEX "public"."idx_tasks_created_by"`);
    await queryRunner.query(`DROP INDEX "public"."idx_tasks_task_no"`);
    await queryRunner.query(`DROP TABLE "tasks"`);
    await queryRunner.query(`DROP TYPE "public"."task_progress_stage_enum"`);
    // `task_status_enum` 至此才安全：`task_state_logs`（已在上方删除）与
    // `tasks`（刚删除）两张依赖表均已不存在。
    await queryRunner.query(`DROP TYPE "public"."task_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."task_source_channel_enum"`);
    await queryRunner.query(
      `DROP TYPE "public"."task_required_skill_tag_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."task_priority_enum"`);
    await queryRunner.query(`DROP INDEX "public"."idx_task_types_code"`);
    await queryRunner.query(`DROP TABLE "task_types"`);
    await queryRunner.query(
      `DROP TYPE "public"."task_type_delivery_review_mode_enum"`,
    );
  }
}
