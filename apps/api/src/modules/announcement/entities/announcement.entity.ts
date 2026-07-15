// `Announcement`（公告主体）实体 — 《任务卡集》docs/17 §4 ANN-1 领域模型逐字。
//
// trap-1 提示（《任务卡》§0.3）：`status` 字段同名出现在十余个实体上但各自
// 状态机独立；本实体 `status` 的唯一状态机守卫在
// `../announcement-status.util.ts`，禁止在业务代码任意位置直写本枚举值绕过
// `assertAnnouncementStatusTransitionLegal()`。
//
// 状态机（ANN-1 卡文原文）：DRAFT → PUBLISHED → ARCHIVED，均为**终态不可恢复**
// （无 ARCHIVED → 任何态、无 PUBLISHED → DRAFT 的回退弧）。
//
// 乐观锁：`version` 字段用于 `PATCH /:id` 的 `expectedVersion` 冲突检测——
// 客户端必须携带当前已知 `version`，与库内不一致直接 409
// `ANNOUNCEMENT_VERSION_CONFLICT`（卡文《接口契约》逐字）。本仓库目前无
// `@VersionColumn` 先例（TypeORM 自动乐观锁列），本卡采用手写整型列 + 服务层
// 显式比对，写法更贴合"客户端显式携带 expectedVersion"这一契约语义（自动
// `@VersionColumn` 由 ORM 静默递增，不便对外暴露"期望版本"概念）。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** `Announcement.status` 状态机取值集合 — 卡文原文：DRAFT/PUBLISHED/ARCHIVED，终态不可恢复。 */
export type AnnouncementStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";

@Entity("announcements")
@Index("idx_announcements_status", ["status"])
@Index("idx_announcements_public_projection", [
  "status",
  "publicVisible",
  "publishedRevisionNumber",
])
export class Announcement {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({
    type: "enum",
    enum: ["DRAFT", "PUBLISHED", "ARCHIVED"],
    enumName: "announcement_status_enum",
    default: "DRAFT",
  })
  status!: AnnouncementStatus;

  /** 当前最新 revision 号（每次 PATCH 递增，`AnnouncementRevision.revisionNumber` 对应）。 */
  @Column({ type: "int", default: 1 })
  currentRevisionNumber!: number;

  /** 最近一次已发布（`POST /:id/publications`）冻结的 revision 号；未发布过为 null。 */
  @Column({ type: "int", nullable: true })
  publishedRevisionNumber!: number | null;

  /** D1-A：公开投影的独立开关，不复用 revision 的受众语义。 */
  @Column({ type: "boolean", default: false })
  publicVisible!: boolean;

  /** 创建者（后续 revision 由 PATCH 调用者写入 `AnnouncementRevision.createdByMemberId`，本字段记录发起人）。 */
  @Column({ type: "uuid" })
  createdByMemberId!: string;

  /** 乐观锁：`PATCH /:id` 必带 `expectedVersion`，与本字段不一致 409。 */
  @Column({ type: "int", default: 1 })
  version!: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
