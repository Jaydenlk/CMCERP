// `#works`（首页作品墙 · 近期精选）专用的最小数据形状 —— 刻意与
// `public-work-types.ts` 的 `PublicWorkItem`（`/public/works` 真实响应形状）
// 分开定义，不共用同一形状：`WorksWall` 只关心"这一格渲染什么"（媒介类型/
// 标题/封面 URL），不需要 `department`/`goal`/`startAt`/`endAt` 等完整作品
// 字段，调用方（`page.tsx`）负责把真实 `PublicWorkItem` 收窄成本文件的形状。
//
// B-LANDING 接线记录：真实数据源是 `GET /public/works`（PUB-1 D2 拍板
// "作品=Project"，`docs/17a`）。`coverImageUrl` 为 `null`/未提供即代表"结构位
// 就绪、该作品未设封面"的诚实空态，`WorksWall` 在该字段缺失时渲染诚实占位
// 格（相机图标），不回退到任何 mock/stock 图片（反屎山铁律：编假图/假数据
// = FAIL）。
export type WorksMediaKind = "photo" | "video";

/** `WorksWall` 内部逐格渲染用的完整形状——`span`/`kind` 由 `GRID_SLOTS`
 * 结构模板决定（纯 UI 版式元数据，见 `WorksWall.tsx` 头注释），`id`/
 * `title`/`coverImageUrl` 可被调用方传入的真实数据覆盖。 */
export interface WorkPreviewItem {
  id: string;
  kind: WorksMediaKind;
  title: string;
  coverImageUrl?: string;
}

/**
 * 调用方（`page.tsx`）按 `GRID_SLOTS` 顺序传入的真实作品覆盖数据——只提供
 * "这一格具体是哪件作品"（`id`/`title`/`coverImageUrl`），版式与媒介类型
 * （`span`/`kind`）由 `WorksWall` 内部 `GRID_SLOTS` 结构决定，不由调用方
 * 指定（`GRID_SLOTS` 头注释："每个网格位的版式...是纯 UI 结构元数据，与
 * 这一格具体是哪件作品无关"）。`coverImageUrl` 为 `null` 时该格渲染诚实
 * 占位（相机图标），不是加载失败态。
 */
export interface WorkPreviewOverride {
  id: string;
  title: string;
  coverImageUrl: string | null;
}
