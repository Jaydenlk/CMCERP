// Mock 版 `knowledge/` 业务逻辑 —— 契约对齐 `apps/api/src/modules/knowledge/knowledge.service.ts`
// （《接口》§3.7、《数据模型》§9/§16）。仅供 Next route handler
// （`src/app/api/knowledge/**/route.ts`）调用，不得被页面组件直接引用（同
// `mock-task-service.ts`/`mock-contribution-service.ts` 既有约定）。
//
// 忠实性红线（任务卡 T27 硬约束，逐字）："知识库 draft 详情非本人创建时的 403
// 拦截必须复用 T24 后端已实现的可见性判定结果，禁止在前端另建一套权限判断
// 逻辑"——本文件 `canView()` 逐字对齐真实后端 `knowledge.service.ts` 第
// 424-428 行三分支判据（published 全体可见 / 创建人本人可见 / DH+ 可见），
// 不发明第四种放行条件，也不因 mock 环境"图省事"而放宽。
import { randomUUID } from "node:crypto";
import {
  MOCK_KNOWLEDGE_ITEMS,
  type MockKnowledgeItem,
  type MockKnowledgeItemType,
  type MockKnowledgePublishStatus,
} from "./mock-knowledge-data";
import type { RoleCode } from "./mock-role";
import { isDHPlus } from "./mock-role";

export class MockKnowledgeError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }

  toBody(): { error: { code: string; message: string } } {
    return { error: { code: this.code, message: this.message } };
  }
}

export interface KnowledgeCaller {
  memberId: string;
  roleCodes: RoleCode[];
}

/** 逐字对齐真实后端 `knowledge.service.ts canView()`（第424-428行）。 */
function canView(item: MockKnowledgeItem, caller: KnowledgeCaller): boolean {
  if (item.publishStatus === "published") return true;
  if (item.createdByMemberId === caller.memberId) return true;
  return isDHPlus(caller.roleCodes);
}

/** 《接口》§3.7 行2 权限："DH+ | ST（可提交待审）"——干事也可创建，无角色一律拒绝。 */
function assertCanCreate(caller: KnowledgeCaller): void {
  // mock 环境三种角色码（IC/DH/ST）覆盖全部登录身份，未命中即视为角色异常。
  const allowed = caller.roleCodes.includes("DH") || caller.roleCodes.includes("IC") || caller.roleCodes.includes("ST");
  if (!allowed) {
    throw new MockKnowledgeError(403, "FORBIDDEN_ROLE", "这个操作需要更高权限，找部长或管理员处理一下");
  }
}

/** 《接口》§3.7 行5 权限："DH+"（审核角色）。 */
function assertReviewer(caller: KnowledgeCaller): void {
  if (!isDHPlus(caller.roleCodes)) {
    throw new MockKnowledgeError(403, "FORBIDDEN_ROLE", "这个操作需要更高权限，找部长或管理员处理一下");
  }
}

// ---------------------------------------------------------------------
// GET /knowledge/items（《接口》§3.7 行1）—— 全文搜索命中标题/摘要
// ---------------------------------------------------------------------

export interface ListKnowledgeItemsQuery {
  itemType?: MockKnowledgeItemType;
  tags?: string[];
  keyword?: string;
  publishStatus?: MockKnowledgePublishStatus;
  page?: number;
  pageSize?: number;
}

export function listKnowledgeItems(
  caller: KnowledgeCaller,
  query: ListKnowledgeItemsQuery,
): { data: MockKnowledgeItem[]; meta: { page: number; pageSize: number; total: number } } {
  let filtered = MOCK_KNOWLEDGE_ITEMS.slice();
  if (query.itemType) filtered = filtered.filter((i) => i.itemType === query.itemType);
  if (query.publishStatus) filtered = filtered.filter((i) => i.publishStatus === query.publishStatus);

  // 干事查询他人 draft/pending_review → 结果集中静默过滤（非报错，列表接口既定行为，
  // 《接口》§3.7 行1 异常测试要点原文）。
  filtered = filtered.filter((item) => canView(item, caller));

  if (query.keyword) {
    const kw = query.keyword;
    filtered = filtered.filter(
      (item) => item.title.includes(kw) || (item.contentSummary?.includes(kw) ?? false),
    );
  }
  if (query.tags?.length) {
    filtered = filtered.filter((item) => query.tags!.some((tag) => item.tags?.includes(tag)));
  }

  const page = query.page && query.page > 0 ? query.page : 1;
  const pageSize = query.pageSize && query.pageSize > 0 ? Math.min(query.pageSize, 100) : 20;
  const start = (page - 1) * pageSize;
  const pageRows = filtered.slice(start, start + pageSize);
  return { data: pageRows, meta: { page, pageSize, total: filtered.length } };
}

// ---------------------------------------------------------------------
// GET /knowledge/items/:id（《接口》§3.7 行2）—— 无权查看 draft → 403
// ---------------------------------------------------------------------

export function getKnowledgeItemById(caller: KnowledgeCaller, id: string): MockKnowledgeItem {
  const item = MOCK_KNOWLEDGE_ITEMS.find((i) => i.id === id);
  if (!item) {
    throw new MockKnowledgeError(404, "NOT_FOUND", "没找到这条记录，可能已经被删掉了");
  }
  if (!canView(item, caller)) {
    throw new MockKnowledgeError(403, "FORBIDDEN_VISIBILITY", "这条不是你能看的内容");
  }
  return item;
}

// ---------------------------------------------------------------------
// POST /knowledge/items（《接口》§3.7 行2）—— 原子封装（mock 层同步完成，
// 不模拟队列延迟，真实飞书排队场景在后端已验证，本层职责是"契约形状一致"）
// ---------------------------------------------------------------------

export interface CreateKnowledgeItemInput {
  itemType: MockKnowledgeItemType;
  title: string;
  category?: string;
  tags?: string[];
  isImportant: boolean;
  contentSummary?: string;
}

export function createKnowledgeItem(caller: KnowledgeCaller, dto: CreateKnowledgeItemInput): MockKnowledgeItem {
  assertCanCreate(caller);
  if (!dto.title || !dto.title.trim()) {
    throw new MockKnowledgeError(400, "VALIDATION_FAILED", "《标题》还没填，写一下再提交");
  }

  const now = new Date().toISOString();
  const initialPublishStatus: MockKnowledgePublishStatus = dto.isImportant ? "pending_review" : "published";
  const created: MockKnowledgeItem = {
    id: `know-${randomUUID()}`,
    itemType: dto.itemType,
    title: dto.title,
    category: dto.category ?? null,
    tags: dto.tags ?? null,
    feishuDocId: `feishu-doc-${randomUUID().slice(0, 8)}`,
    contentSummary: dto.contentSummary ?? null,
    publishStatus: initialPublishStatus,
    isImportant: dto.isImportant,
    reviewedByMemberId: null,
    createdByMemberId: caller.memberId,
    digestCoveredDate: null,
    digestExcludesPrivateChat: null,
    createdAt: now,
    updatedAt: now,
  };
  MOCK_KNOWLEDGE_ITEMS.push(created);
  return created;
}

// ---------------------------------------------------------------------
// POST /knowledge/items/:id/publish（《接口》§3.7 行4）
// ---------------------------------------------------------------------

export function publishKnowledgeItem(caller: KnowledgeCaller, id: string): MockKnowledgeItem {
  const item = MOCK_KNOWLEDGE_ITEMS.find((i) => i.id === id);
  if (!item) throw new MockKnowledgeError(404, "NOT_FOUND", "没找到这条记录，可能已经被删掉了");

  const dhPlus = isDHPlus(caller.roleCodes);
  const isST = caller.roleCodes.includes("ST");
  if (!dhPlus && !(isST && !item.isImportant)) {
    throw new MockKnowledgeError(403, "FORBIDDEN_ROLE", "这个操作需要更高权限，找部长或管理员处理一下");
  }
  if (item.isImportant && item.publishStatus !== "pending_review" && item.publishStatus !== "published") {
    throw new MockKnowledgeError(422, "BUSINESS_RULE_REJECTED", "这是重要文档，需要先送审");
  }
  if (item.isImportant && item.publishStatus === "draft") {
    throw new MockKnowledgeError(422, "BUSINESS_RULE_REJECTED", "这是重要文档，需要先送审");
  }

  item.publishStatus = "published";
  if (item.isImportant) item.reviewedByMemberId = caller.memberId;
  item.updatedAt = new Date().toISOString();
  return item;
}

// ---------------------------------------------------------------------
// POST /knowledge/items/:id/review（《接口》§3.7 行5）—— 发布审核队列通过/驳回
// ---------------------------------------------------------------------

export interface ReviewKnowledgeItemInput {
  decision: "approved" | "rejected";
}

export function reviewKnowledgeItem(
  caller: KnowledgeCaller,
  id: string,
  dto: ReviewKnowledgeItemInput,
): MockKnowledgeItem {
  assertReviewer(caller);
  const item = MOCK_KNOWLEDGE_ITEMS.find((i) => i.id === id);
  if (!item) throw new MockKnowledgeError(404, "NOT_FOUND", "没找到这条记录，可能已经被删掉了");
  if (item.publishStatus !== "pending_review") {
    throw new MockKnowledgeError(409, "STATE_TRANSITION_ILLEGAL", "这条文档不在待审核状态，刷新看看最新情况再操作");
  }

  item.publishStatus = dto.decision === "approved" ? "published" : "draft";
  if (dto.decision === "approved") item.reviewedByMemberId = caller.memberId;
  item.updatedAt = new Date().toISOString();
  return item;
}

// ---------------------------------------------------------------------
// GET /knowledge/daily-digests（《接口》§3.7 行7）
// ---------------------------------------------------------------------

export function listDailyDigests(caller: KnowledgeCaller, date?: string): MockKnowledgeItem[] {
  if (!isDHPlus(caller.roleCodes) && !caller.roleCodes.includes("ST")) {
    throw new MockKnowledgeError(403, "FORBIDDEN_ROLE", "这个操作需要更高权限，找部长或管理员处理一下");
  }
  return MOCK_KNOWLEDGE_ITEMS.filter(
    (i) => i.itemType === "daily_digest" && (!date || i.digestCoveredDate === date),
  );
}

// ---------------------------------------------------------------------
// GET /knowledge/review-queue —— mock 层扩展的聚合视图（同 `mock-task-service.ts`
// `listPendingApprovals()` 既有先例：真实后端只读端点按 publishStatus 过滤查询，
// 看板"发布审核队列"由前端对 `publishStatus='pending_review'` 结果聚合展示，
// 权限口径与 `assertReviewer()` 一致，不发明后端未提供的聚合端点）。
// ---------------------------------------------------------------------

export function listPendingReviewItems(caller: KnowledgeCaller): MockKnowledgeItem[] {
  if (!isDHPlus(caller.roleCodes)) return [];
  return MOCK_KNOWLEDGE_ITEMS.filter((i) => i.publishStatus === "pending_review");
}
