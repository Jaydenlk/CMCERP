// `KnowledgeItem.publishStatus` 状态机守卫 — 唯一状态写入入口（《数据模型》
// §9.1.1）。
//
// trap-1 提示（《任务卡》T24"禁止触碰清单"逐字，同 `../task/task-state-machine.ts`
// 头部注释同一红线）：`publishStatus`/`status` 字段同名出现在多个实体上但
// 各自状态机独立；本文件仅负责 `KnowledgeItem.publishStatus`，禁止被其余
// 实体（`Task.status`/`BorrowRecord.status`/...）的状态机复用，也禁止抽成
// 通用 `setStatus()` 工具函数跨实体复用。
//
// 状态图严格对齐《数据模型》§9.1.1 原文，禁止执行期改写/优化状态命名：
//   draft --isImportant=false，直接发布--> published
//   draft --isImportant=true，提交审核--> pending_review --审核通过--> published
//   pending_review --审核不通过--> draft
//
// T32 追加（append-only，不改动上述原文状态图，只补一条回滚边）：《接口》
// §4.11 `publish_document` 回滚方式="unpublish_document（转回 draft）"、
// §4.12 `delete_knowledge_item` 回滚方式="软删除（保留记录，rollback()
// 恢复可见性）"——T32 卡"无新表无迁移，走 knowledge 现有表"，两个高风险
// action 的回滚与"已删除态"均复用本状态机现有的 draft 状态承载（delete
// 语义=迁回 draft，从 `GET /knowledge/items` 面向"全体可见"的 published
// 列表中消失，创建人/DH+/ST 仍可见，天然满足"软删除、保留记录"，见
// 《数据模型》§9.1"draft/pending_review 仅创建人与审核角色可见"），不新增
// 字段/表。`published --> draft` 此前是终态（无出边），本卡按接口文档
// 显式要求补一条边，供 `knowledge.service.ts` 新增的
// `unpublishItem()`/`softDeleteItem()` 调用（`bot/orchestrator/actions/
// {publish-document,delete-knowledge-item}.action.ts` 的 `rollback()`
// 复用该服务层方法，不绕过状态机直写字段）。
import { KnowledgePublishStatus } from "./entities/knowledge-item.entity";

const LEGAL_TRANSITIONS: Readonly<Record<KnowledgePublishStatus, readonly KnowledgePublishStatus[]>> = {
  draft: ["published", "pending_review"],
  pending_review: ["published", "draft"],
  published: ["draft"],
};

export class IllegalKnowledgePublishTransitionError extends Error {
  constructor(from: KnowledgePublishStatus, to: KnowledgePublishStatus) {
    super(`KnowledgeItem.publishStatus 非法迁移：${from} -> ${to}`);
    this.name = "IllegalKnowledgePublishTransitionError";
  }
}

/** 迁入 `published` 但 `isImportant=true` 且未经 `pending_review→approved` 审核。 */
export class KnowledgeImportantReviewRequiredError extends Error {
  constructor() {
    super(
      "重要文档未经 pending_review→approved 审核不得直接发布（《接口》§3.7 POST /knowledge/items/:id/publish 行）",
    );
    this.name = "KnowledgeImportantReviewRequiredError";
  }
}

export interface KnowledgePublishSnapshot {
  id: string;
  publishStatus: KnowledgePublishStatus;
  isImportant: boolean;
}

export interface KnowledgePublishTransitionContext {
  /** `toStatus==='published'` 时用于校验"重要文档必须先过 pending_review"。 */
  viaReviewApproval?: boolean;
}

/**
 * 校验并计算 `KnowledgeItem.publishStatus` 迁移结果——**唯一**状态写入入口，
 * 其余代码不得直写 `publishStatus` 枚举值绕过本函数。
 *
 * @throws IllegalKnowledgePublishTransitionError 非法迁移（如 `published`
 *   迁出，或 `pending_review` 直接迁 `pending_review`）。
 * @throws KnowledgeImportantReviewRequiredError `draft` 且 `isImportant=true`
 *   的记录尝试不经审核直接迁 `published`（《接口》§3.7 `POST
 *   /knowledge/items/:id/publish` 行"重要文档未经 pending_review→approved
 *   直接发布 → BUSINESS_RULE_REJECTED"）。
 */
export function transitionKnowledgePublishStatus(
  item: KnowledgePublishSnapshot,
  toStatus: KnowledgePublishStatus,
  context: KnowledgePublishTransitionContext = {},
): KnowledgePublishSnapshot {
  const allowedTargets = LEGAL_TRANSITIONS[item.publishStatus];
  if (!allowedTargets.includes(toStatus)) {
    throw new IllegalKnowledgePublishTransitionError(item.publishStatus, toStatus);
  }

  if (
    toStatus === "published" &&
    item.publishStatus === "draft" &&
    item.isImportant &&
    !context.viaReviewApproval
  ) {
    throw new KnowledgeImportantReviewRequiredError();
  }

  return { id: item.id, publishStatus: toStatus, isImportant: item.isImportant };
}
