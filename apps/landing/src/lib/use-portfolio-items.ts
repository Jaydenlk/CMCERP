"use client";

// 共享 hook —— `/portfolio` 完整作品墙页取数逻辑。B-LANDING 接线：真实数据
// 源是 `GET /public/works`（PUB-1 D2，`docs/17a`），经本 app 内的
// `src/app/api/knowledge/items/route.ts` 服务端代理转发（浏览器侧走同源
// 请求，避免额外 CORS 配置；路由物理路径未更名，见该文件头注释）。
//
// 真实 `/public/works` 只支持 `page`/`pageSize` 分页，没有 mock 时代的
// `itemType`/`keyword`/`tags` 过滤参数——`/public/works` 返回的每一条本身
// 就是"作品"，不再需要按 itemType 二次过滤，本 hook 不再传这些参数（同
// `route.ts` 头注释：非能力缺口，是 mock 臆造字段的自然退场）。
//
// 已知限制（诚实登记，非阻断缺口）：真实端点单页上限 `pageSize<=100`
// （`PublicListQueryDto`），"全部作品"页面当前直接请求上限值近似"全部"，
// 未实现分页/加载更多 UI（原 mock 版本同样没有）；若已发布作品超过 100
// 条，会有余下条目取不到，需后续补分页交互，不在本卡范围。
import { useEffect, useState } from "react";
import type { PublicWorkItem } from "./public-work-types";

const ALL_WORKS_PAGE_SIZE = 100;

interface UsePortfolioItemsResult {
  items: PublicWorkItem[];
  loading: boolean;
  error: boolean;
}

export function usePortfolioItems(limit?: number): UsePortfolioItemsResult {
  const [items, setItems] = useState<PublicWorkItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(false);

    const params = new URLSearchParams();
    params.set("pageSize", String(limit ?? ALL_WORKS_PAGE_SIZE));

    fetch(`/api/knowledge/items?${params.toString()}`)
      .then((res) => {
        if (!res.ok) throw new Error(`unexpected status ${res.status}`);
        return res.json();
      })
      .then((body: { data?: PublicWorkItem[] }) => {
        if (cancelled) return;
        setItems(body.data ?? []);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [limit]);

  return { items, loading, error };
}
