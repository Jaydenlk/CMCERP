// `LandingContent`（landing 页面单例指针）实体 — docs/17 §2 LAND-1 行 + 派工
// prompt 逐字："LandingContent 单例（或命名区块集），revision 不可变"、
// "DRAFT→PUBLISHED 单一 published、历史复制成 draft"。
//
// 单例约束：本表全库存在期间恒为 1 行——主键固定为
// `SINGLETON_LANDING_CONTENT_ID`（本文件导出常量），服务层 `getOrCreateContent()`
// 用该固定 id 做 `findOneBy`/首次创建，不存在"多行竞争"的并发问题（同一固定
// 主键第二次 `INSERT` 会被主键唯一约束天然拒绝，不需要额外的部分唯一索引）。
//
// 指针语义（派工 prompt《实现顺序》第4步逐字："get 当前 published/draft、
// patch 编辑区块建新 revision、publish 切换单一 published、历史复制成
// draft"）：
// - `draftRevisionId`：当前编辑中的 revision（恒非空——单例创建时即建
//   初始 draft revision）。
// - `publishedRevisionId`：当前对外发布的 revision，可空（从未 publish
//   过时为 null）。publish 操作把 `draftRevisionId` 的内容"切换"为新的
//   `publishedRevisionId`（旧 published 被替换，语义为"单一 published"，
//   不保留多个同时生效的发布版）。
// - 发布后再次编辑：服务层把当前 `publishedRevisionId` 指向的 revision
//   内容复制成一行新 revision 挂为新的 `draftRevisionId`（"历史复制成
//   draft"，不是清空重填）。
import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from "typeorm";

/** 单例固定主键——全库恒只有一行 `landing_contents`，不存在第二个 id。 */
export const SINGLETON_LANDING_CONTENT_ID = "00000000-0000-4000-8000-000000000001";

@Entity("landing_contents")
export class LandingContent {
  @PrimaryColumn({ type: "uuid" })
  id!: string;

  @Column({ type: "uuid" })
  draftRevisionId!: string;

  @Column({ type: "uuid", nullable: true })
  publishedRevisionId!: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
