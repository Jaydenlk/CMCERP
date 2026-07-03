// 手写迁移 — `approval_records` 建表（T13 落地的 `ApprovalRecord` 实体，见
// `../modules/approval/entities/approval-record.entity.ts`，《数据模型》
// §13.1）+ 补充 T11 遗留的跨模块外键（`tasks.currentReworkSourceApprovalId`
// → `approval_records.id`，与 `1783020000000-create-task.ts` 当年给
// `availability_overrides.sourceTaskId` 补外键的手法完全对称——那次是"晚到的
// `Task` 表反过来给早到的 `AvailabilityOverride` 补外键"，这次是"晚到的
// `ApprovalRecord` 表反过来给早到的 `Task` 补外键"）。
//
// 《行为纪律》§7 第3条要求：本文件参照仓库既有全部迁移的产出风格手写（未使用
// `typeorm migration:generate` 自动生成——本仓库锁定的 `typeorm@1.0.0`
// CLI 在本机通过 `ts-node` 注册链路加载 `apps/api/src/data-source.ts` 时与
// 仓库 `tsconfig.json` 的 `NodeNext` 模块解析存在已知冲突，见
// `../../scripts/migrate.js` 头部注释；改为对照 `ApprovalRecord` 实体字段表
// 与仓库既有 5 个迁移文件的书写风格手工逐列编写，产出后同样经过人工逐行
// 审查，过程记录如下（完整记录另见任务交付报告"迁移审查记录"一节）：
//
// 1.【核对】`approval_records` 表 10 列逐一核对
//    `../modules/approval/entities/approval-record.entity.ts`：
//    `subjectType`/`reviewRound`/`decision` 三个 pg ENUM 取值集合与
//    《数据模型》§13.1 字段表逐字对齐；`subjectId` 为 `varchar(100)`（弱引用，
//    刻意不建 FK，见实体文件头部注释）；`approverMemberId` 为 `uuid NOT NULL`
//    并建 FK（详见第2条）；`isChairDeputyForInstructor` 默认 `false`；
//    `comment`/`decidedAt` 均可空（业务层必填判据见
//    `../modules/approval/approval-state-machine.ts`，不在 DB 层重复实现，
//    与仓库既有迁移"跨字段条件规则收敛到状态机/服务层"的一贯原则一致）。
// 2.【设计决定】`approverMemberId` 外键：`Member` 依业务规则永不硬删除
//    （《数据模型》§2.1.1，只走 `status='departed'` 软状态机），写入时刻必然
//    指向真实存在的 `Member`，与 `tasks.taskTypeId`/`tasks.createdByMemberId`
//    同一处理手法——建 `RESTRICT` 而非 `SET NULL`（本列不可为空，`RESTRICT`
//    不要求列可空，`SET NULL` 则要求），与 `AuditLog.actorMemberId`"系统占位
//    actor 不一定实际存在于 members 表，故不建 FK"的场景不同，本列不适用
//    该例外。
// 3.【索引】`idx_approval_records_subject`（`subjectType`,`subjectId` 复合，
//    支撑"查询某个 subject 的全部审批记录"，`GET /approvals` 的唯一查询路径）
//    与 `idx_approval_records_approver_decision`（`approverMemberId`,
//    `decision` 复合）——与《数据模型》§13.1"索引要点"逐字对齐，均非唯一索引
//    （同一 subject 的初审+终审、创意视频双审的两条记录必然共享同一
//    `subjectId`，不得建唯一约束）。
// 4.【跨模块补充】`tasks.currentReworkSourceApprovalId` 外键：T11 落地 `Task`
//    实体时 `ApprovalRecord` 尚未存在，该列暂以裸 `uuid` 落地并在实体注释中
//    明确"待 T13 落地 ApprovalRecord 后补充"；本迁移在 `approval_records`
//    建表之后追加 `ALTER TABLE "tasks" ADD CONSTRAINT ... FOREIGN KEY
//    ("currentReworkSourceApprovalId") REFERENCES "approval_records"("id")
//    ON DELETE SET NULL`（审批记录被清理不应连坐删除任务本身，任务的返工
//    历史仍是任务自身的事实，仅"指向哪条审批记录"这一指针失去意义时置空，
//    与 `availability_overrides.sourceTaskId → tasks` 外键的 `ON DELETE
//    SET NULL` 语义完全对称）。`down()` 中对应移除该约束，且必须排在
//    `approval_records` 表 `DROP TABLE` 之前执行（外键依赖顺序，同
//    `1783020000000-create-task.ts` 审查记录第6条的既有处理原则）。
// 5.【真实验证】已在本地一次性 docker 容器 `t13-verify-pg`（`postgres:15`，
//    宿主机端口 5445——5432/5433/5434 均已被其余并行任务/仓库默认配置占用，
//    5460 被同一时段另一并行任务 `t19-verify-pg` 占用，故改用 5445）上，
//    从空库开始依次重放既有 5 个迁移
//    （`1783017021716-create-org-timetable`/`1783020000000-create-task`/
//    `1783025211867-create-invite-code`/`1783030000000-add-person-field-fk`/
//    `1783043076330-create-privacy-tables`）得到迁移前基线后，真实执行本迁移
//    `up()`（3 条 `CREATE TYPE` + 1 条 `CREATE TABLE` + 2 条 `CREATE INDEX`
//    + 2 条 `ALTER TABLE ... ADD CONSTRAINT` 全部成功）与 `down()`（按依赖
//    反序全部回滚成功，`\dt`/`\dT` 确认 `approval_records` 表与 3 个新枚举
//    类型已清空，`tasks` 表本身与其 `currentReworkSourceApprovalId` 列均
//    完好保留、仅约束被移除，其余既有表完全未受影响），非仅静态审阅；
//    完整命令输出见任务交付报告"迁移审查记录"一节，验证完毕后已清理该
//    一次性容器。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateApprovalRecords1783100000000 implements MigrationInterface {
  name = "CreateApprovalRecords1783100000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."approval_subject_type_enum" AS ENUM('task_self_creation', 'task_delivery_review', 'creative_video_dual_review', 'equipment_borrow', 'recruitment_onboarding')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."approval_review_round_enum" AS ENUM('initial_by_project_leader', 'final_by_department_head', 'final_by_instructor_or_chair_deputy', 'sole_by_department_head', 'sole_by_equipment_manager_or_department_head', 'sole_by_department_head_or_instructor_chair')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."approval_decision_enum" AS ENUM('pending', 'approved', 'rejected', 'rework_required')`,
    );
    await queryRunner.query(
      `CREATE TABLE "approval_records" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "subjectType" "public"."approval_subject_type_enum" NOT NULL, "subjectId" character varying(100) NOT NULL, "reviewRound" "public"."approval_review_round_enum" NOT NULL, "approverMemberId" uuid NOT NULL, "isChairDeputyForInstructor" boolean NOT NULL DEFAULT false, "decision" "public"."approval_decision_enum" NOT NULL DEFAULT 'pending', "comment" text, "decidedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_b990e39e7b9917d6921fa1880a3" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_approval_records_subject" ON "approval_records" ("subjectType", "subjectId") `,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_approval_records_approver_decision" ON "approval_records" ("approverMemberId", "decision") `,
    );
    await queryRunner.query(
      `ALTER TABLE "approval_records" ADD CONSTRAINT "FK_9b23fb1bd4de3bcf0c7dfba36ac" FOREIGN KEY ("approverMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "tasks" ADD CONSTRAINT "FK_54682c4e281ec160b678ef807b2" FOREIGN KEY ("currentReworkSourceApprovalId") REFERENCES "approval_records"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "tasks" DROP CONSTRAINT "FK_54682c4e281ec160b678ef807b2"`,
    );
    await queryRunner.query(
      `ALTER TABLE "approval_records" DROP CONSTRAINT "FK_9b23fb1bd4de3bcf0c7dfba36ac"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_approval_records_approver_decision"`,
    );
    await queryRunner.query(`DROP INDEX "public"."idx_approval_records_subject"`);
    await queryRunner.query(`DROP TABLE "approval_records"`);
    await queryRunner.query(`DROP TYPE "public"."approval_decision_enum"`);
    await queryRunner.query(`DROP TYPE "public"."approval_review_round_enum"`);
    await queryRunner.query(`DROP TYPE "public"."approval_subject_type_enum"`);
  }
}
