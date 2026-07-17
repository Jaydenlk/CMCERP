// 真实 `GET /public/works` 服务端客户端 —— 匿名公开端点（G57，
// `apps/api/src/modules/public/public.controller.ts` `works()`），landing 无
// 登录态，不需要任何鉴权 header（同域内 mobile-portal `real-task-api-client.ts`
// 的"真实 API 客户端封装单独一个文件"既有约定，本文件是 landing 侧对应物，
// 只是本端点匿名、没有 `Authorization: Bearer` 那一段）。
//
// 两处调用方共用本文件，避免重复维护 base URL 拼接 / 封面 URL 解析逻辑：
// - `app/page.tsx`（首页作品墙预览区，Server Component 直调）；
// - `app/api/knowledge/items/route.ts`（`/portfolio` 完整作品墙页走的
//   Route Handler 代理，浏览器侧 `use-portfolio-items.ts` 通过它取数）。
import type { PublicWorksListResult } from "./public-work-types";

function apiBaseUrl(): string {
  const url = process.env.NEXT_PUBLIC_API_BASE_URL;
  if (!url) {
    throw new Error("NEXT_PUBLIC_API_BASE_URL 未配置，见 .env.example");
  }
  return url;
}

export interface FetchPublicWorksParams {
  page?: number;
  pageSize?: number;
}

/** 真实 `GET /public/works`；匿名可读，`published=true AND publicVisible=true`
 * 双条件过滤已在后端查询层完成（`public-query.reader.ts` `listWorks()`），
 * 前端不重复判断可见性。真实端点只接受 `page`/`pageSize` 两个查询参数
 * （见 `PublicListQueryDto`），没有 mock 时代 `/knowledge/items` 支持的
 * `itemType`/`keyword`/`tags` 过滤能力——`/public/works` 返回的每一条本身
 * 就是"作品"（Project），不存在需要按 itemType 再筛一层的场景，这不是
 * 能力缺口，是 mock 臆造字段的自然退场（`docs/15` §8 决策树第 1 点后半）。 */
export async function fetchPublicWorks(
  params: FetchPublicWorksParams = {},
): Promise<PublicWorksListResult> {
  const search = new URLSearchParams();
  if (params.page) search.set("page", String(params.page));
  if (params.pageSize) search.set("pageSize", String(params.pageSize));
  const qs = search.toString();

  const response = await fetch(`${apiBaseUrl()}/public/works${qs ? `?${qs}` : ""}`, {
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`GET /public/works unexpected status ${response.status}`);
  }
  return (await response.json()) as PublicWorksListResult;
}

/**
 * 真实后端返回的 `coverImageUrl` 是相对站点根的路径（形如
 * `/api/v1/public/works/{id}/cover`），不含协议+主机——landing 与真实
 * apps/api 是不同 origin（不同端口/域名部署），若直接把这段相对路径塞进
 * `<img src>`，浏览器会解析到 landing 自己的 origin 上（404），必须拼上
 * 真实 API 的 origin 才能正确加载。
 *
 * `NEXT_PUBLIC_API_BASE_URL` 本身已含 `/api/v1` 后缀（见 `.env.example`：
 * `http://localhost:3105/api/v1`），只能取其 origin（协议+主机+端口）再拼
 * `coverImageUrl`，不能把整段 base url 原样拼接——否则会重复出现
 * `/api/v1/api/v1/...`，404。
 */
export function resolveWorkCoverUrl(coverImageUrl: string | null): string | null {
  if (!coverImageUrl) return null;
  const origin = new URL(apiBaseUrl()).origin;
  return `${origin}${coverImageUrl}`;
}
