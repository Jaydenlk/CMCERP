"use client";

// 共享 hook —— 首页作品墙预览区与 `/portfolio` 完整作品墙页都需要同一份取数逻辑
// （避免重复 `useEffect`+`fetch` 样板代码，最简代码原则）。同 T14
// `tasks/page.tsx` 既有 `useEffect`+`fetch` 客户端取数模式，实际发起
// `GET /knowledge/items?itemType=portfolio` HTTP 请求（任务卡 T40 step2 指定
// 端点），走本 app 内的 mock BFF 路由 `src/app/api/knowledge/items/route.ts`。
import { useEffect, useState } from "react";
import type { MockKnowledgeItem } from "./mock-knowledge-types";

interface UsePortfolioItemsResult {
  items: MockKnowledgeItem[];
  loading: boolean;
  error: boolean;
}

export function usePortfolioItems(limit?: number): UsePortfolioItemsResult {
  const [items, setItems] = useState<MockKnowledgeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(false);

    const params = new URLSearchParams();
    params.set("itemType", "portfolio");
    if (limit) params.set("pageSize", String(limit));

    fetch(`/api/knowledge/items?${params.toString()}`)
      .then((res) => {
        if (!res.ok) throw new Error(`unexpected status ${res.status}`);
        return res.json();
      })
      .then((body: { data?: MockKnowledgeItem[] }) => {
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
