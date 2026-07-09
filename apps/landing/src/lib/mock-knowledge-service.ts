// Mock 版 `knowledge/` 只读查询逻辑 —— 契约对齐
// `apps/api/src/modules/knowledge/knowledge.service.ts` `listItems()`
// （《接口》§3.7 行1）。仅供 Next route handler
// （`src/app/api/knowledge/items/route.ts`）调用，不得被页面组件直接引用
// （同 `mock-task-service.ts` 既有约定）。
//
// landing 无登录态（公网访问，无 `callerId`）：真实后端 `listItems()` 按
// 调用者身份过滤可见的 `draft`/`pending_review`（创建人与审核角色可见，
// 《接口》§3.7 行1 权限列）；landing 没有任何调用者身份，等价于
// "谁都不是创建人/审核角色"，因此只能看到 `publishStatus='published'`——
// 本 mock 层不额外发明权限分支，直接在过滤条件里恒定要求 `published`，
// 忠实复现"无身份=只见已发布"这一后端行为的边界情况（而非省略过滤图省事）。
import { MOCK_PORTFOLIO_ITEMS } from "./mock-knowledge-data";
import type { KnowledgeItemType, MockKnowledgeItem } from "./mock-knowledge-types";

export interface ListKnowledgeItemsQuery {
  itemType?: KnowledgeItemType;
  tags?: string[];
  keyword?: string;
  page?: number;
  pageSize?: number;
}

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

export function listKnowledgeItems(
  query: ListKnowledgeItemsQuery,
): { data: MockKnowledgeItem[]; meta: { page: number; pageSize: number; total: number } } {
  // 公网无登录态 → 恒等价于"无调用者身份"，只返回 published（见文件头注释）。
  let visible = MOCK_PORTFOLIO_ITEMS.filter((item) => item.publishStatus === "published");

  if (query.itemType) {
    visible = visible.filter((item) => item.itemType === query.itemType);
  }
  if (query.keyword) {
    const kw = query.keyword;
    visible = visible.filter(
      (item) => item.title.includes(kw) || (item.contentSummary?.includes(kw) ?? false),
    );
  }
  if (query.tags?.length) {
    visible = visible.filter((item) => query.tags!.some((tag) => item.tags?.includes(tag)));
  }

  const page = query.page && query.page > 0 ? query.page : 1;
  const pageSize = query.pageSize && query.pageSize > 0 ? Math.min(query.pageSize, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
  const start = (page - 1) * pageSize;
  const pageItems = visible.slice(start, start + pageSize);

  return { data: pageItems, meta: { page, pageSize, total: visible.length } };
}
