// `TaskType`（任务类型，可扩展字典）实体 — 《数据模型》§4.1。
//
// `code` 内置 `creative_video`/`business_trip`，但文档明确"可后台扩展新增枚举值"，
// 因此不落地为 pg ENUM 类型（否则新增枚举值需要 `ALTER TYPE ... ADD VALUE`
// 迁移，与"后台可扩展"的产品要求冲突），改用带唯一索引的 `varchar`。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 交付验收模式 — 对应 PRD §4.2.10"部长验收"/"部长+指导老师双审"。
 * 固定两值，未标注"可扩展"，落地为 pg ENUM（区别于上方 `code` 字段处理方式）。
 */
export type TaskTypeDeliveryReviewMode =
  | "department_head_only"
  | "department_head_and_instructor_dual";

@Entity("task_types")
export class TaskType {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  /** 内置值 `creative_video`/`business_trip`，可后台扩展新增，故非 pg ENUM。 */
  @Index("idx_task_types_code", { unique: true })
  @Column({ type: "varchar", length: 50, unique: true })
  code!: string;

  @Column({ type: "varchar", length: 100 })
  displayName!: string;

  /** `creative_video` 类型必为 `true`（业务层校验职责，见迁移审查记录）。 */
  @Column({ type: "boolean", default: false })
  requiresOriginalVideoUrl!: boolean;

  @Column({
    type: "enum",
    enum: ["department_head_only", "department_head_and_instructor_dual"],
    enumName: "task_type_delivery_review_mode_enum",
  })
  deliveryReviewMode!: TaskTypeDeliveryReviewMode;

  /**
   * `[能力缺口]`：飞书无 schema 字段类型，仅作为系统内部校验依据，不同步
   * （《数据模型》§4.1）。扩展类型自定义字段结构定义，选填。
   */
  @Column({ type: "jsonb", nullable: true })
  extraFieldSchema!: Record<string, unknown> | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
