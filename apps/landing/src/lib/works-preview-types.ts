// `#works`（首页作品墙 · 近期精选）专用的最小数据形状 —— 刻意与
// `mock-knowledge-types.ts` 的 `MockKnowledgeItem`（`/portfolio` 完整作品墙页
// 使用，走 mock BFF `api/knowledge/items`）分开定义，不共用同一形状。
//
// 原因（TASKLOG 同步记录，供 works-cover 后端线接手时对齐）：
// 首页 `#works` 是全站转化路径上最强的说服物料、紧跟 Hero，不能用
// stock 图片/占位假图冒充"我们拍过的浙理"（反屎山铁律）。真实数据源应为
// `/public/works`（Project 形状：项目名/目标/部门/起止时间），但该端点
// **目前没有封面图字段**——works-cover 后端线正在补"作品加封面字段 +
// 打通上传 + `/public/works` 带出封面 URL"这条能力。在那条线交付前，本类型
// 只描述"网格里这一格是什么媒介类型（图/视频）+ 可选真实封面 URL"，
// `coverImageUrl` 留空即代表"结构位就绪、数据未接入"的诚实空态，不编造
// 任何 mock 图片 URL。
export type WorksMediaKind = "photo" | "video";

export interface WorkPreviewItem {
  id: string;
  kind: WorksMediaKind;
  title: string;
  /**
   * TODO(works-cover 后端)：待 `/public/works` 补上封面 URL 字段后，
   * 由调用方（`page.tsx`）改为真实 fetch 传入；当前恒为 `undefined`，
   * `WorksWall` 在该字段缺失时渲染诚实占位格，不回退到任何假图。
   */
  coverImageUrl?: string;
}
