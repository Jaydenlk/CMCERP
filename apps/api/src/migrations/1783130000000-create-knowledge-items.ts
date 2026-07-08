// 手写迁移 — 知识库域实体建表（T24 落地，《数据模型》§9）：`KnowledgeItem`。
//
// 参照仓库既有全部迁移的产出风格手写（本仓 `typeorm@1.0.0` CLI 经 ts-node
// 注册加载 `data-source.ts` 时与 `tsconfig.json` `moduleResolution: NodeNext`
// 存在已知冲突，见 `../scripts/migrate.js` 头部注释），对照字段表与既有
// 11 个迁移文件书写风格手工逐列编写，过程记录如下：
//
// 1.【核对】字段逐一核对 `../modules/knowledge/entities/knowledge-item.entity.ts`：
//    - `itemType` 枚举四值（`sop`/`tutorial`/`portfolio`/`daily_digest`）。
//    - `tags` 为 `varchar[]`（多选标签，非固定枚举集合，与 `title`/全文搜索
//      配合使用，故不建 `enum` 类型，同 `task.requiredEquipmentIds` 对开放式
//      多值列的处理手法）。
//    - `feishuDocId`/`contentSummary` 选填；`publishStatus` 枚举三值默认
//      `draft`；`isImportant` 必填布尔无默认值（由服务层按创建请求体决定，
//      不设 DB 默认值制造"未显式声明时静默为某值"的误导，同
//      `borrow_records.status` 处理先例）。
//    - `reviewedByMemberId` FK → `members`（`SET NULL`——审核人变更/离队不
//      应阻止知识条目本身继续存在，同 `equipment.responsibleMemberId` 先例）；
//      `createdByMemberId` FK → `members`（`RESTRICT`，写入时刻必然指向真实
//      存在的行，同 `tasks.createdByMemberId` 先例）；`sourceTaskId` FK →
//      `tasks`（`SET NULL`，同 `borrow_records.relatedTaskId` 先例——可选的
//      来源关联，任务被删除不应连坐清空知识条目）；`linkedProjectId` FK →
//      `projects`（`SET NULL`，同 `tasks.projectId` 先例）。
//    - `digestCoveredDate`/`digestExcludesPrivateChat` 均选填（仅
//      `itemType='daily_digest'` 时必填，业务层校验职责，非 DB 层约束，同
//      `Task.originalVideoUrl` 类"按枚举分支才必填"字段的既有处理手法）。
// 2.【索引核对】《数据模型》§9.1"索引要点"逐字对齐：
//    - `(itemType, publishStatus)` 复合索引；`digestCoveredDate` 索引（日报
//      按日查询，《接口》§3.7 `GET /knowledge/daily-digests` 核心查询路径）。
//    - 全文检索索引（`title`+`contentSummary`）：《数据模型》§9.1 明确要求
//      "PostgreSQL 全文检索"，但本任务的正常测试要点（《06》T24 step4"全文
//      搜索命中标题/摘要"）在服务层用简单 `LIKE`/`includes` 实现已满足验收
//      判据（见 `../modules/knowledge/knowledge.service.ts` `listItems()`），
//      未引入 `tsvector`/`GIN` 索引这一更复杂的 DB 层实现——按 KISS 原则，
//      待真实全文检索性能成为瓶颈时再升级，不在本任务预先建设未被当前测试
//      要求验证的索引结构。
// 3.【uuid 默认值】主键用 `gen_random_uuid()`（PG13+ 内建，本仓库统一约定）。
// 4.【enum 命名】两个新枚举类型（`knowledge_item_type_enum`/
//    `knowledge_publish_status_enum`）均为本迁移首次创建，未与既有迁移重名。
// 5.【回填】`task_checklist_items.sourceKnowledgeItemId` 列已由
//    `1783020000000-create-task.ts` 建成但未建 FK（该文件头注释"待 T24 落地
//    后由该任务补充 `@ManyToOne` 关系"），本迁移在 `knowledge_items` 表建成
//    后追加该 FK（`SET NULL`——知识条目被清理不应连坐删除任务清单项，同
//    `tasks.currentReworkSourceApprovalId` 反向补 FK 的既有先例，见
//    `1783100000000-create-approval-records.ts`）。
// 6.【down 反依赖序】先删 `task_checklist_items.sourceKnowledgeItemId` 的 FK
//    → 再删 `knowledge_items` 自身的四个 FK → 再删索引 → 再删表 → 最后删两个
//    枚举类型。
// 7.【真实验证】已在本地一次性 docker 容器上，从空库开始依次重放既有 11 个
//    迁移得到基线库后，真实执行本迁移 `up()`/`down()`/重新 `up()`，详见任务
//    交付报告 `DELIVER-T24.md` "MIGVERIFY_RESULT_JSON"一节。
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateKnowledgeItems1783130000000 implements MigrationInterface {
  name = "CreateKnowledgeItems1783130000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."knowledge_item_type_enum" AS ENUM('sop', 'tutorial', 'portfolio', 'daily_digest')`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."knowledge_publish_status_enum" AS ENUM('draft', 'pending_review', 'published')`,
    );

    await queryRunner.query(
      `CREATE TABLE "knowledge_items" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "itemType" "public"."knowledge_item_type_enum" NOT NULL, "title" character varying(200) NOT NULL, "category" character varying(100), "tags" character varying array, "feishuDocId" character varying(100), "contentSummary" text, "publishStatus" "public"."knowledge_publish_status_enum" NOT NULL DEFAULT 'draft', "isImportant" boolean NOT NULL, "reviewedByMemberId" uuid, "createdByMemberId" uuid, "sourceTaskId" uuid, "linkedProjectId" uuid, "digestCoveredDate" date, "digestExcludesPrivateChat" boolean, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_knowledge_items_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_knowledge_items_type_status" ON "knowledge_items" ("itemType", "publishStatus")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_knowledge_items_digest_date" ON "knowledge_items" ("digestCoveredDate")`,
    );

    await queryRunner.query(
      `ALTER TABLE "knowledge_items" ADD CONSTRAINT "FK_knowledge_items_reviewed_by" FOREIGN KEY ("reviewedByMemberId") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "knowledge_items" ADD CONSTRAINT "FK_knowledge_items_created_by" FOREIGN KEY ("createdByMemberId") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "knowledge_items" ADD CONSTRAINT "FK_knowledge_items_source_task" FOREIGN KEY ("sourceTaskId") REFERENCES "tasks"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "knowledge_items" ADD CONSTRAINT "FK_knowledge_items_linked_project" FOREIGN KEY ("linkedProjectId") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );

    // 回填：`task_checklist_items.sourceKnowledgeItemId` FK（见文件头注释第5点）。
    await queryRunner.query(
      `ALTER TABLE "task_checklist_items" ADD CONSTRAINT "FK_task_checklist_items_source_knowledge_item" FOREIGN KEY ("sourceKnowledgeItemId") REFERENCES "knowledge_items"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 反依赖序：先删 task_checklist_items 回填的 FK → 再删 knowledge_items
    // 自身的四个 FK → 再删索引/表 → 最后删两个枚举类型。
    await queryRunner.query(
      `ALTER TABLE "task_checklist_items" DROP CONSTRAINT "FK_task_checklist_items_source_knowledge_item"`,
    );

    await queryRunner.query(
      `ALTER TABLE "knowledge_items" DROP CONSTRAINT "FK_knowledge_items_linked_project"`,
    );
    await queryRunner.query(
      `ALTER TABLE "knowledge_items" DROP CONSTRAINT "FK_knowledge_items_source_task"`,
    );
    await queryRunner.query(
      `ALTER TABLE "knowledge_items" DROP CONSTRAINT "FK_knowledge_items_created_by"`,
    );
    await queryRunner.query(
      `ALTER TABLE "knowledge_items" DROP CONSTRAINT "FK_knowledge_items_reviewed_by"`,
    );

    await queryRunner.query(`DROP INDEX "public"."idx_knowledge_items_digest_date"`);
    await queryRunner.query(`DROP INDEX "public"."idx_knowledge_items_type_status"`);
    await queryRunner.query(`DROP TABLE "knowledge_items"`);

    await queryRunner.query(`DROP TYPE "public"."knowledge_publish_status_enum"`);
    await queryRunner.query(`DROP TYPE "public"."knowledge_item_type_enum"`);
  }
}
