// `KnowledgeItem`（SOP/教程/作品/日报统一承载）— 《数据模型》§9（PRD §4.7）。
//
// trap-1 提示（《任务卡》T24 禁止触碰清单/《06》断点坐标）：`publishStatus`
// 字段同名出现在多个实体上但各自状态机独立（同 `Task.status`/
// `BorrowRecord.status` 先例）；本实体 `publishStatus` 的唯一状态机守卫在
// `../knowledge-publish.state-machine.ts`，禁止抽成通用 `setStatus()` 工具
// 函数跨实体复用，也禁止被其余实体的状态机导入/复用。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { Task } from "../../task/entities/task.entity";
import { Project } from "../../project/entities/project.entity";

export type KnowledgeItemType = "sop" | "tutorial" | "portfolio" | "daily_digest";

/**
 * `publishStatus` 状态机取值集合 — 《数据模型》§9.1.1 状态图原文：
 *   draft --isImportant=false，直接发布--> published
 *   draft --isImportant=true，提交审核--> pending_review --审核通过--> published
 *   pending_review --审核不通过--> draft
 * 守卫方法见 `../knowledge-publish.state-machine.ts`。
 */
export type KnowledgePublishStatus = "draft" | "pending_review" | "published";

@Entity("knowledge_items")
@Index("idx_knowledge_items_type_status", ["itemType", "publishStatus"])
@Index("idx_knowledge_items_digest_date", ["digestCoveredDate"])
export class KnowledgeItem {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({
    type: "enum",
    enum: ["sop", "tutorial", "portfolio", "daily_digest"],
    enumName: "knowledge_item_type_enum",
  })
  itemType!: KnowledgeItemType;

  @Column({ type: "varchar", length: 200 })
  title!: string;

  @Column({ type: "varchar", length: 100, nullable: true })
  category!: string | null;

  /** 多选标签，分类/全文搜索用（《数据模型》§9.1）。 */
  @Column({ type: "varchar", array: true, nullable: true })
  tags!: string[] | null;

  /**
   * `publishStatus` 非 `draft` 时必填（对应飞书云文档 ID）。"先建空文档、再
   * 逐块写入"两步操作由 `../knowledge.service.ts` 的 `createItem()` 封装为
   * 单一原子方法，调用方无需感知两步过程（《架构》§3.1 第 4 点）。今晚飞书
   * 为 mock，真实文档创建联调见 EXT2（《任务卡》T24 step5）。
   */
  @Column({ type: "varchar", length: 100, nullable: true })
  feishuDocId!: string | null;

  /**
   * G47 幂等标记：`../queue/feishu-write.processor.ts` 在调用
   * `FeishuWikiClient.createNode()`（飞书 Wiki v2 create 节点端点官方未声明
   * 幂等键，见《文档20》第26行 VERIFIED 结论）**之前**落此时间戳（两阶段提交
   * 第一阶段）。worker 崩溃重放时，若本字段非空但 `feishuDocId` 仍为空，说明
   * 上一次执行"可能已经真实调用过飞书"但结果未知，processor 据此触发
   * `listAllChildren()` 存在性核对而非盲目重建，避免崩溃窗口内产生孤儿 Wiki
   * 节点。`feishuDocId` 一旦写入即short-circuit（本字段随之不再被读取）。
   */
  @Column({ type: "timestamptz", nullable: true })
  feishuNodeCreationStartedAt!: Date | null;

  /** 系统侧摘要，正文以飞书文档为准，不在系统内重复存全文（《数据模型》§9.1）。 */
  @Column({ type: "text", nullable: true })
  contentSummary!: string | null;

  /** 唯一状态写入入口：`../knowledge-publish.state-machine.ts` 的 `transition()`。 */
  @Column({
    type: "enum",
    enum: ["draft", "pending_review", "published"],
    enumName: "knowledge_publish_status_enum",
    default: "draft",
  })
  publishStatus!: KnowledgePublishStatus;

  /** 重要文档先存草稿待审，普通文档可直接发布（PRD §4.7 文档发布控制）。 */
  @Column({ type: "boolean" })
  isImportant!: boolean;

  /** `publishStatus='published'` 且 `isImportant=true` 时必填。 */
  @Column({ type: "uuid", nullable: true })
  reviewedByMemberId!: string | null;

  @ManyToOne(() => Member, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "reviewedByMemberId" })
  reviewedByMember!: Member | null;

  @Column({ type: "uuid", nullable: true })
  createdByMemberId!: string;

  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "createdByMemberId" })
  createdByMember!: Member;

  @Column({ type: "uuid", nullable: true })
  sourceTaskId!: string | null;

  @ManyToOne(() => Task, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "sourceTaskId" })
  sourceTask!: Task | null;

  @Column({ type: "uuid", nullable: true })
  linkedProjectId!: string | null;

  @ManyToOne(() => Project, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "linkedProjectId" })
  linkedProject!: Project | null;

  /** `itemType='daily_digest'` 时必填（对应汇总的自然日）。 */
  @Column({ type: "date", nullable: true })
  digestCoveredDate!: string | null;

  /**
   * `itemType='daily_digest'` 时必填且恒为 `true`（日报仅提炼工作相关内容，
   * 不含私人对话原文，PRD §4.7/§4.14）。
   */
  @Column({ type: "boolean", nullable: true })
  digestExcludesPrivateChat!: boolean | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
