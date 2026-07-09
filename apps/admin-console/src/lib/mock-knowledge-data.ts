// Mock 固定数据 — 对应《数据模型》§9 `KnowledgeItem`，字段集合与
// `apps/api/src/modules/knowledge/entities/knowledge-item.entity.ts` 对齐
// （同 `mock-task-data.ts`/`mock-contribution-data.ts` 头部注释既有设计思路，
// 仅供开发态/Playwright 验收使用，不接触真实数据库）。
//
// 成员 id 复用 `mock-contribution-data.ts` 的花名册（同一组固定 mock 成员，
// 跨模块 id 一致，供 Playwright 验收登录不同角色时看到一致的成员身份）。
export type MockKnowledgeItemType = "sop" | "tutorial" | "portfolio" | "daily_digest";
export type MockKnowledgePublishStatus = "draft" | "pending_review" | "published";

export interface MockKnowledgeItem {
  id: string;
  itemType: MockKnowledgeItemType;
  title: string;
  category: string | null;
  tags: string[] | null;
  feishuDocId: string | null;
  contentSummary: string | null;
  publishStatus: MockKnowledgePublishStatus;
  isImportant: boolean;
  reviewedByMemberId: string | null;
  createdByMemberId: string;
  digestCoveredDate: string | null;
  digestExcludesPrivateChat: boolean | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * 固定登记不同 `publishStatus`/创建人组合，覆盖《接口》§3.7 行1/2 全部测试
 * 要点：published 全体可见、draft 仅创建人+DH 可见（干事查他人 draft 详情 →
 * 403，任务卡 T27 边界场景）、pending_review 待审核队列展示。
 */
export const MOCK_KNOWLEDGE_ITEMS: MockKnowledgeItem[] = [
  {
    id: "know-sop-001",
    itemType: "sop",
    title: "活动摄影标准流程 SOP",
    category: "摄影",
    tags: ["SOP", "活动"],
    feishuDocId: "feishu-doc-sop-001",
    contentSummary: "涵盖活动前设备检查、现场机位、交付格式三个阶段的标准动作。",
    publishStatus: "published",
    isImportant: false,
    reviewedByMemberId: null,
    createdByMemberId: "mock-member-feishu-001",
    digestCoveredDate: null,
    digestExcludesPrivateChat: null,
    createdAt: "2026-06-01T02:00:00.000Z",
    updatedAt: "2026-06-01T02:00:00.000Z",
  },
  {
    id: "know-tutorial-002",
    itemType: "tutorial",
    title: "剪映调色入门教程",
    category: "后期",
    tags: ["教程", "剪映", "调色"],
    feishuDocId: "feishu-doc-tut-002",
    contentSummary: "从曲线、色轮到 LUT 导入的入门操作演示。",
    publishStatus: "published",
    isImportant: false,
    reviewedByMemberId: null,
    createdByMemberId: "mock-member-staff-002",
    digestCoveredDate: null,
    digestExcludesPrivateChat: null,
    createdAt: "2026-06-05T06:30:00.000Z",
    updatedAt: "2026-06-05T06:30:00.000Z",
  },
  {
    id: "know-portfolio-003",
    itemType: "portfolio",
    title: "毕业季专题摄影作品集",
    category: "作品",
    tags: ["作品", "毕业季"],
    feishuDocId: "feishu-doc-port-003",
    contentSummary: "毕业季项目的精选交付作品，供 Landing 作品墙调用。",
    publishStatus: "published",
    isImportant: true,
    reviewedByMemberId: "mock-member-feishu-001",
    createdByMemberId: "mock-member-staff-001",
    digestCoveredDate: null,
    digestExcludesPrivateChat: null,
    createdAt: "2026-06-10T09:00:00.000Z",
    updatedAt: "2026-06-12T03:00:00.000Z",
  },
  // 待审核队列——重要文档，创建后 pending_review（PRD §4.7"重要文档先存草稿待审"）。
  {
    id: "know-sop-004",
    itemType: "sop",
    title: "迎新晚会拍摄 SOP（对外发布草案）",
    category: "SOP",
    tags: ["SOP", "迎新晚会", "对外发布"],
    feishuDocId: "feishu-doc-sop-004",
    contentSummary: "对外发布用的迎新晚会拍摄规范，涉及公众号同步发布，需审核。",
    publishStatus: "pending_review",
    isImportant: true,
    reviewedByMemberId: null,
    createdByMemberId: "mock-member-staff-001",
    digestCoveredDate: null,
    digestExcludesPrivateChat: null,
    createdAt: "2026-07-08T08:00:00.000Z",
    updatedAt: "2026-07-08T08:00:00.000Z",
  },
  {
    id: "know-tutorial-005",
    itemType: "tutorial",
    title: "航拍稳定器使用教程（待审）",
    category: "设备",
    tags: ["教程", "设备", "稳定器"],
    feishuDocId: "feishu-doc-tut-005",
    contentSummary: "稳定器上手校准与常见故障排查，标记重要供新人必学。",
    publishStatus: "pending_review",
    isImportant: true,
    reviewedByMemberId: null,
    createdByMemberId: "mock-member-staff-002",
    digestCoveredDate: null,
    digestExcludesPrivateChat: null,
    createdAt: "2026-07-08T10:00:00.000Z",
    updatedAt: "2026-07-08T10:00:00.000Z",
  },
  // 干事自建的 draft，非本人不可见——任务卡 T27 边界场景①核心数据。
  {
    id: "know-draft-006",
    itemType: "tutorial",
    title: "个人剪辑笔记（未发布草稿）",
    category: "后期",
    tags: ["草稿"],
    feishuDocId: null,
    contentSummary: "陈干事的个人剪辑心得草稿，尚未提交审核。",
    publishStatus: "draft",
    isImportant: false,
    reviewedByMemberId: null,
    createdByMemberId: "mock-member-staff-001",
    digestCoveredDate: null,
    digestExcludesPrivateChat: null,
    createdAt: "2026-07-09T01:00:00.000Z",
    updatedAt: "2026-07-09T01:00:00.000Z",
  },
  // 日报（itemType='daily_digest'）——GET /knowledge/daily-digests 数据源。
  {
    id: "know-digest-007",
    itemType: "daily_digest",
    title: "2026-07-08 工作日报",
    category: null,
    tags: null,
    feishuDocId: "feishu-doc-digest-007",
    contentSummary: "昨日完成任务 4 条，进行中 3 条，接力交接 1 次，无异常。",
    publishStatus: "published",
    isImportant: false,
    reviewedByMemberId: null,
    createdByMemberId: "mock-member-feishu-001",
    digestCoveredDate: "2026-07-08",
    digestExcludesPrivateChat: true,
    createdAt: "2026-07-09T03:00:00.000Z",
    updatedAt: "2026-07-09T03:00:00.000Z",
  },
];
