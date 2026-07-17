// 真实 `GET /public/works` 响应形状 —— 与
// `apps/api/src/modules/public/dto/public-response.dto.ts` `WorkPublicItemDto`
// 字段口径逐字对齐（PUB-1 D2 拍板"作品=Project"，`docs/17a` D2 行；不是
// `docs/12` 里已被 PUB-1 取代的旧"作品=knowledge itemType=portfolio"设计）。
//
// 客户端（浏览器）与服务端（Next.js Server Component / route.ts）都会用到
// 这份类型，本文件不含任何 `fetch` 调用（纯类型），可安全被 "use client"
// 组件与服务端代码同时 import，不会把服务端专用逻辑打进浏览器 bundle。
export type WorkDepartment = "photo" | "video" | "joint";

export interface PublicWorkItem {
  id: string;
  name: string;
  /** 项目目标/简介，纯文本，可为空（真实字段，非编造摘要）。 */
  goal: string | null;
  department: WorkDepartment;
  /** ISO 日期（`YYYY-MM-DD`）。 */
  startAt: string;
  endAt: string;
  /**
   * 封面图 URL。`null` = 该作品未设置封面（诚实值，非"加载失败"）。
   * 非空时已由服务端（`public-works-api.ts` `resolveWorkCoverUrl()` /
   * `route.ts`）解析为可直接用于 `<img src>` 的完整绝对 URL（真实后端只
   * 返回相对站点根的路径，landing 与 apps/api 是不同 origin，浏览器端必须
   * 拿到带协议+主机的完整 URL 才能正确加载，不能让每个消费组件各自拼接）。
   */
  coverImageUrl: string | null;
}

export interface PublicWorksListMeta {
  page: number;
  pageSize: number;
  total: number;
}

export interface PublicWorksListResult {
  data: PublicWorkItem[];
  meta: PublicWorksListMeta;
}

/** `department` 枚举 → 展示文案，供作品墙卡片渲染用（同 `real-session.ts`
 * `realRoleLabelOf()` 既有的"枚举码→中文标签"映射约定，非编造新分类）。 */
export const WORK_DEPARTMENT_LABELS: Record<WorkDepartment, string> = {
  photo: "摄影部",
  video: "视频部",
  joint: "联合制作",
};
