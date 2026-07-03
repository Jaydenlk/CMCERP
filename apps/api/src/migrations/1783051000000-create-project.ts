// 手写/精简迁移 — project 域两实体建表 + 补齐 T02/T12 两处跨模块遗留外键
// （《数据模型》§6）。
//
// 《行为纪律》§7第3条要求：本文件由仓外临时脚本复刻 `typeorm
// migration:generate` 内部调用（`driver.createSchemaBuilder().log()`，绕开
// 该 CLI 自带 ts-node 注册与本仓库 `tsconfig.json` `moduleResolution:
// NodeNext` 的已知冲突，同 `apps/api/scripts/migrate.js` 头部注释记录的
// 原因）自动生成初稿后，经人工逐行审查并修正，过程记录如下（完整记录另见
// 任务交付报告"迁移审查记录"一节）：
//
// 1.【修正，关键 bug】自动生成产物中 `projects`/`project_members` 两张表的
//    uuid 主键默认值均为 `DEFAULT uuid_generate_v4()`（依赖 `uuid-ossp`
//    扩展，本仓库从未 `CREATE EXTENSION "uuid-ossp"`，插入时会报错"function
//    uuid_generate_v4() does not exist"）——原因是 `data-source.ts` 至今未
//    设置 `uuidExtension: "pgcrypto"` 选项（`1783020000000-create-task.ts`
//    头部注释早已提示这一遗留缺口，但截至本任务接手时仍未被后续任何任务
//    补上）。审查后两处均改为 T02/T11/T12/TASM 四个既有迁移文件统一使用的
//    Postgres 13+ 内置 `gen_random_uuid()`（PG15 原生自带，不依赖任何扩展，
//    已在本地 docker-compose `postgres:15` 空库上验证既有 5 个迁移全部
//    使用该写法且真实插入数据正常），保持仓库内 uuid 默认值写法一致，不
//    引入新的扩展依赖。
// 2.【修正，关键 bug，与 `1783020000000-create-task.ts` 审查记录第 1 条
//    同一类问题】自动生成产物的 `down()` 语句顺序是"生成器内部记录顺序的
//    简单逆转"，未考虑跨表依赖：原始产物把 `DROP TABLE "project_members"`
//    排在最前面（先于该表自身 FK/索引的 DROP），把两条跨模块 FK
//    （`tasks.projectId`/`role_assignments.scopeProjectId` 指向
//    `projects.id`）的 `DROP CONSTRAINT` 排在最后（晚于 `DROP TABLE
//    "projects"`）——按此顺序真实执行会报错"cannot drop table projects
//    because other objects depend on it"。审查后调整为严格反依赖序：先
//    删两条跨模块 FK → 再删 `project_members` 自身 FK → 再删
//    `project_members` 索引与表 → 再删 `projects` 索引与表 → 最后删两个
//    枚举类型（此时已无任何表引用）。已在本地容器上重新验证 `down()`
//    全部语句无依赖顺序报错。
// 3.【核对，未改动】两张表字段逐一核对《数据模型》§6.1（`Project`）/§6.2
//    （`ProjectMember`）字段表，未发现自动生成 SQL 包含文档未登记的字段/表。
// 4.【核对，未改动】索引：`projects`（`(department,status)` 复合，对齐"索引
//    要点"）；`project_members`（`(projectId,memberId,leftAt)` 复合 +
//    `(projectId,memberId)` 部分唯一索引 `WHERE "leftAt" IS NULL`，对齐
//    "索引要点"原文"同一成员同项目仅一条当前有效记录，`leftAt IS NULL`
//    唯一"——用 Postgres 部分唯一索引精确表达该约束，而非在整张表上加
//    `(projectId,memberId)` 全量唯一索引（后者会错误阻止"同一成员历史上
//    多次加入又退出同一项目"这一合法场景）。
// 5.【核对，未改动】CHECK 约束：两张表字段表未登记任何数值型结构性约束，
//    本迁移不引入 CHECK；`endAt >= startAt`（项目起止日期）审查后判定为
//    业务层校验职责（`project.service.ts` 的 `createProject()`/
//    `updateProject()`），与《数据模型》§6 对跨字段条件规则的既有处理原则
//    一致（同 T02/T12 对同类规则"不在 DB 层重复实现"的先例）。
// 6.【新增，两处硬性回填义务】
//    (a) `RoleAssignment.scopeProjectId` 外键（T02 遗留，登记于该实体文件
//        注释"待 T19 补 FK"）：`ALTER TABLE "role_assignments" ADD
//        CONSTRAINT ... FOREIGN KEY ("scopeProjectId") REFERENCES
//        "projects"("id") ON DELETE RESTRICT`——理由见
//        `role-assignment.entity.ts` 本次改动的字段注释："本条记录的角色
//        任命事实本身就是围绕某个具体项目展开的，`scopeProjectId` 是该
//        记录不可分离的主体属性，`SET NULL` 会让'`roleType='project_leader'`
//        时必填'这一约束在数据库层被悄悄破坏成一条无主项目的悬空记录；
//        `Project` 依业务规则通过 §6.1.1 状态机流转，不存在正常业务流程
//        物理删除项目行的场景，`RESTRICT` 只在真的有人尝试物理删除一个仍
//        有历史任命记录关联的项目这一异常操作路径上生效"。
//    (b) `Task.projectId` 外键（T12 遗留，登记于该实体文件注释）：
//        `ALTER TABLE "tasks" ADD CONSTRAINT ... FOREIGN KEY ("projectId")
//        REFERENCES "projects"("id") ON DELETE SET NULL`——与
//        `AvailabilityOverride.sourceTaskId`（T02→T12 回填先例）同一处理
//        精神："项目被删除时仅解除关联、不级联删除任务本身"，任务是否
//        挂靠某专项小组是可选的软分组关系。
// 7.【真实验证】已在本地一次性 postgres:15 容器（`t19-verify-pg`，端口
//    5460，避开 5432-5435 与其余并行任务占用端口）上真实执行：(a) 先重放
//    既有 5 个迁移得到基线库；(b) 执行本迁移 `up()`——2 个新 pg ENUM 类型、
//    2 张新表、3 条新索引、4 条新 FK（2 条表内 + 2 条跨模块回填）全部创建
//    成功；(c) 执行本迁移 `down()`——按修正后的反依赖序全部回滚成功，
//    `\dt`/`\dT` 确认 2 张新表与 2 个新枚举类型已清空，`tasks`/
//    `role_assignments` 两张既有表完好保留（仅回填的 FK 约束被移除，列
//    本身与既有数据不受影响）；(d) 重新执行 `up()` 确认可重复应用；非仅
//    静态审阅。验证完毕后已清理该一次性容器。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateProject1783051000000 implements MigrationInterface {
  name = "CreateProject1783051000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."project_department_enum" AS ENUM('photo', 'video', 'joint')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."project_status_enum" AS ENUM('active', 'closed', 'archived')`,
    );
    await queryRunner.query(
      `CREATE TABLE "projects" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "name" character varying(200) NOT NULL, "goal" text, "department" "public"."project_department_enum" NOT NULL, "startAt" date NOT NULL, "endAt" date NOT NULL, "status" "public"."project_status_enum" NOT NULL DEFAULT 'active', "wrapupReportKnowledgeItemId" uuid, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_6271df0a7aed1d6c0691ce6ac50" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_projects_department_status" ON "projects" ("department", "status")`,
    );
    await queryRunner.query(
      `CREATE TABLE "project_members" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "projectId" uuid NOT NULL, "memberId" uuid NOT NULL, "joinedAt" TIMESTAMP WITH TIME ZONE NOT NULL, "leftAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_0b2f46f804be4aea9234c78bcc9" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "idx_project_members_current_unique" ON "project_members" ("projectId", "memberId") WHERE "leftAt" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_project_members_project_member_left" ON "project_members" ("projectId", "memberId", "leftAt")`,
    );
    await queryRunner.query(
      `ALTER TABLE "project_members" ADD CONSTRAINT "FK_d19892d8f03928e5bfc7313780c" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "project_members" ADD CONSTRAINT "FK_54d46aa2bc99ad80d2f77539731" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    // 硬性回填义务 (b)：`Task.projectId`（T12 遗留）。
    await queryRunner.query(
      `ALTER TABLE "tasks" ADD CONSTRAINT "FK_e08fca67ca8966e6b9914bf2956" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    // 硬性回填义务 (a)：`RoleAssignment.scopeProjectId`（T02 遗留）。
    await queryRunner.query(
      `ALTER TABLE "role_assignments" ADD CONSTRAINT "FK_92b064dbb466d1f7289880cb518" FOREIGN KEY ("scopeProjectId") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 反依赖序（审查修正第2条）：先删两条跨模块 FK，再删 `project_members`
    // 自身 FK/索引/表，再删 `projects` 索引/表，最后删枚举类型。
    await queryRunner.query(
      `ALTER TABLE "role_assignments" DROP CONSTRAINT "FK_92b064dbb466d1f7289880cb518"`,
    );
    await queryRunner.query(
      `ALTER TABLE "tasks" DROP CONSTRAINT "FK_e08fca67ca8966e6b9914bf2956"`,
    );
    await queryRunner.query(
      `ALTER TABLE "project_members" DROP CONSTRAINT "FK_54d46aa2bc99ad80d2f77539731"`,
    );
    await queryRunner.query(
      `ALTER TABLE "project_members" DROP CONSTRAINT "FK_d19892d8f03928e5bfc7313780c"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_project_members_project_member_left"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."idx_project_members_current_unique"`,
    );
    await queryRunner.query(`DROP TABLE "project_members"`);
    await queryRunner.query(`DROP INDEX "public"."idx_projects_department_status"`);
    await queryRunner.query(`DROP TABLE "projects"`);
    await queryRunner.query(`DROP TYPE "public"."project_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."project_department_enum"`);
  }
}
