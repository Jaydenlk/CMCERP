// 手写迁移 — 补齐 T24 审计 FAIL 项遗漏：`Project.wrapupReportKnowledgeItemId`
// 跨域 FK 回填（《数据模型》§6.1 第 362 行：`wrapupReportKnowledgeItemId |
// LINK → KnowledgeItem | 结项后选填`）。
//
// 背景（`AUDIT-T24.md` FAIL 项）：`1783130000000-create-knowledge-items.ts`
// 已回填 `task_checklist_items.sourceKnowledgeItemId` 这一处"待 T24 落地"跨域
// FK 桩点，但遗漏了同批同性质的 `projects.wrapupReportKnowledgeItemId`
// （`1783051000000-create-project.ts` 建表时同样只落了裸 `uuid` 列，未建
// FK）。本迁移单独追加该 FK，不改写已验证过 down() 的
// `1783130000000-create-knowledge-items.ts`（同一模式：新开一个迁移文件对既
// 有表追加约束）。
//
// 1.【ON DELETE 语义核对】与已修复的 `TaskChecklistItem.sourceKnowledgeItemId`
//    同一处理原则：知识条目（结项报告）被清理不应连坐让项目本身的结项记录
//    失效——`SET NULL`，而非 `CASCADE`/`RESTRICT`。与
//    `1783130000000-create-knowledge-items.ts` 内 `knowledge_items` 表自身四
//    个 FK 的既有先例（`sourceTaskId`/`linkedProjectId` 均 `SET NULL`）一致。
// 2.【down 反依赖序】本迁移只新增一条 FK，无表/索引/枚举，`down()` 与 `up()`
//    严格镜像：单条 `DROP CONSTRAINT`。
// 3.【真实验证】已在本地一次性 docker 容器上，从空库开始依次重放既有 12 个
//    迁移（含 `1783130000000-create-knowledge-items.ts`）后，真实执行本迁移
//    `up()`/`down()`/重新 `up()`，详见任务交付报告
//    `DELIVER-T24.md`"MIGVERIFY_RESULT_JSON"一节。
import { MigrationInterface, QueryRunner } from "typeorm";

export class AddProjectWrapupKnowledgeFk1783135000000 implements MigrationInterface {
  name = "AddProjectWrapupKnowledgeFk1783135000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "projects" ADD CONSTRAINT "FK_projects_wrapup_report_knowledge_item" FOREIGN KEY ("wrapupReportKnowledgeItemId") REFERENCES "knowledge_items"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "projects" DROP CONSTRAINT "FK_projects_wrapup_report_knowledge_item"`,
    );
  }
}
