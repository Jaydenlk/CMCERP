// Mock 固定数据 — 对应《数据模型》§9.1 `KnowledgeItem`（`itemType='portfolio'` 子集）。
// 仅供开发态/Playwright 验收使用，不接触任何真实数据库（同 `mock-task-data.ts` 既有约定）。
//
// 刻意保留一条 `coverImageUrl` 指向不存在的资源（`broken-image-intentional.jpg`），
// 用于 Phase-2 Playwright 验收"作品墙图片加载失败兜底"场景（任务卡 T40 边界④，
// 《纪律》§1 第 9 条 `naturalWidth>0` 判据）——该图必须触发 `onError` 兜底占位，
// 断言时其 `naturalWidth` 应保持 0（兜底占位本身不是 <img>，或指向本地可加载的
// 占位图，具体渲染策略见 `PortfolioImage.tsx`）。
import type { MockKnowledgeItem } from "./mock-knowledge-types";

export const MOCK_PORTFOLIO_ITEMS: MockKnowledgeItem[] = [
  {
    id: "portfolio-001",
    itemType: "portfolio",
    title: "2025 迎新晚会主视觉摄影",
    category: "摄影",
    tags: ["活动摄影", "人像"],
    contentSummary: "迎新晚会全场跟拍，涵盖舞台灯光与观众互动瞬间。",
    publishStatus: "published",
    isImportant: true,
    createdAt: "2025-09-12T10:00:00.000Z",
    updatedAt: "2025-09-12T10:00:00.000Z",
    coverImageUrl: "https://images.unsplash.com/photo-1493676304819-0d7a8d026dcf?w=800&q=80",
  },
  {
    id: "portfolio-002",
    itemType: "portfolio",
    title: "校园宣传片《光影四季》",
    category: "视频",
    tags: ["宣传片", "延时摄影"],
    contentSummary: "四季校园风貌延时摄影合集，用于招生宣传与官网展示。",
    publishStatus: "published",
    isImportant: true,
    createdAt: "2025-10-01T08:30:00.000Z",
    updatedAt: "2025-10-01T08:30:00.000Z",
    coverImageUrl: "https://images.unsplash.com/photo-1500462918059-b1a0cb512f1d?w=800&q=80",
  },
  {
    id: "portfolio-003",
    itemType: "portfolio",
    title: "运动会开幕式航拍集锦",
    category: "视频",
    tags: ["航拍", "体育赛事"],
    contentSummary: "运动会开幕式无人机航拍，展现方阵入场全貌。",
    publishStatus: "published",
    isImportant: false,
    createdAt: "2025-04-20T09:00:00.000Z",
    updatedAt: "2025-04-20T09:00:00.000Z",
    coverImageUrl: "https://images.unsplash.com/photo-1517649763962-0c623066013b?w=800&q=80",
  },
  {
    id: "portfolio-004",
    itemType: "portfolio",
    title: "社团联合招新市集人像街拍",
    category: "摄影",
    tags: ["人像", "街拍"],
    contentSummary: "招新市集现场人像抓拍系列，风格明快自然。",
    publishStatus: "published",
    isImportant: false,
    createdAt: "2025-09-05T14:00:00.000Z",
    updatedAt: "2025-09-05T14:00:00.000Z",
    // 刻意失效链接，供 Phase-2 Playwright 验证作品墙图片加载失败兜底路径。
    coverImageUrl: "https://cdn.example-invalid-domain.test/broken-image-intentional.jpg",
  },
  {
    id: "portfolio-005",
    itemType: "portfolio",
    title: "毕业季纪念微电影《四年》",
    category: "视频",
    tags: ["微电影", "毕业季"],
    contentSummary: "毕业季主题微电影，记录四年校园生活片段剪辑成片。",
    publishStatus: "published",
    isImportant: true,
    createdAt: "2025-06-15T11:00:00.000Z",
    updatedAt: "2025-06-15T11:00:00.000Z",
    coverImageUrl: "https://images.unsplash.com/photo-1478720568477-152d9b164e26?w=800&q=80",
  },
  {
    id: "portfolio-006",
    itemType: "portfolio",
    title: "校园文化节舞台纪实",
    category: "摄影",
    tags: ["活动摄影", "舞台"],
    contentSummary: "文化节舞台节目纪实拍摄，覆盖歌舞/话剧/乐队多种表演形式。",
    publishStatus: "published",
    isImportant: false,
    createdAt: "2025-05-18T13:00:00.000Z",
    updatedAt: "2025-05-18T13:00:00.000Z",
    coverImageUrl: "https://images.unsplash.com/photo-1470229722913-7c0e2dbbafd3?w=800&q=80",
  },
  // 未发布草稿，用于验证 mock 层"仅返回 published"过滤（对应《接口》§3.7 行1
  // "全体可见 published；draft/pending_review 仅创建人与审核角色可见"，landing
  // 无登录态、无任何调用者身份，只能看到 published，其余状态一律不在结果集中）。
  {
    id: "portfolio-007",
    itemType: "portfolio",
    title: "（草稿，未发布，不应出现在 Landing）",
    category: "摄影",
    tags: ["草稿"],
    contentSummary: "尚未审核发布的草稿作品，不得在公网 Landing 展示。",
    publishStatus: "draft",
    isImportant: false,
    createdAt: "2025-11-01T00:00:00.000Z",
    updatedAt: "2025-11-01T00:00:00.000Z",
    coverImageUrl: "https://images.unsplash.com/photo-1502920917128-1aa500764cbd?w=800&q=80",
  },
];
