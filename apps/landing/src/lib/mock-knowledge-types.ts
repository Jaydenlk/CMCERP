// 与 `apps/api/src/modules/knowledge/entities/knowledge-item.entity.ts` 字面量类型
// 对齐的前端侧类型出口 —— 不 import 后端代码（前后端目录物理隔离，仅字段口径
// 对齐，延续 T14/T15 既有 mock BFF 约定，见任务卡 T40 "同 T09/T14 mock BFF 模式"）。
export type KnowledgeItemType = "sop" | "tutorial" | "portfolio" | "daily_digest";

export type KnowledgePublishStatus = "draft" | "pending_review" | "published";

/**
 * 字段口径披露（T40 交付说明，非静默发明）：
 * 真实后端 `KnowledgeItem` 实体（《数据模型》§9.1）没有直接的图片 URL 字段——
 * 作品的实际内容（含图片）落在 `feishuDocId` 指向的飞书文档里，系统侧只存
 * `feishuDocId`/`contentSummary` 摘要。真实联调时，作品墙封面图要么①从飞书
 * 文档内容里解析首图（需要额外的飞书文档读取步骤，不在 T40/T24 范围内），
 * 要么②后续给 `KnowledgeItem` 补一个 `coverImageUrl` 字段（需要新迁移，超出
 * T40 前端卡范围）。本 mock 层新增 `coverImageUrl` 仅作为 Phase-1 前端可视化
 * 占位，明确标注为 mock-only 扩展字段，不代表真实契约已有此字段——留给
 * leader/T24 后续对接时决定采用哪种方案。
 */
export interface MockKnowledgeItem {
  id: string;
  itemType: KnowledgeItemType;
  title: string;
  category: string | null;
  tags: string[] | null;
  contentSummary: string | null;
  publishStatus: KnowledgePublishStatus;
  isImportant: boolean;
  createdAt: string;
  updatedAt: string;
  /** mock-only 扩展字段，见上方披露注释；真实契约无此字段。 */
  coverImageUrl: string;
}
