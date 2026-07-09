"use client";

// 知识库列表页 —— 《任务卡》T27 交付物（SOP/教程/作品/日报全文搜索）。
//
// 设计判断（frontend-logic-design L2 管理层，同 `tasks/page.tsx`/`equipment/page.tsx`
// 既有先例）：行内点击统一跳转详情页（L2→详情页），不用弹窗（避免文档摘要
// 被截断）。全文搜索命中标题/摘要（《接口》§3.7 行1 正常测试要点），筛选
// 与分页均走 query 请求，非前端本地过滤（保持与后端契约一致——后端才是
// 唯一可见性判定来源，见文件顶部 draft 403 硬约束说明）。
//
// draft/pending_review 静默过滤（《接口》§3.7 行1 异常测试要点原文"干事查询
// 他人 draft → 结果集中不返回该条，非报错"）：本页列表天然只展示 mock BFF
// 返回的可见数据，不做任何前端二次过滤，因为后端（`listKnowledgeItems()`）
// 已经把不可见项从结果集里剔除——这正是"不得在前端另建权限判断"红线在列表
// 场景下的体现：前端连"要不要显示"这个判断都不用做，后端直接不返回。
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Pagination, Table, type TableColumn } from "@mediahub/ui-desktop";
import type { MockKnowledgeItem, MockKnowledgeItemType, MockKnowledgePublishStatus } from "../../../lib/mock-knowledge-data";
import { KnowledgeTabs } from "./KnowledgeTabs";
import styles from "./knowledge.module.css";

const TYPE_OPTIONS: { value: MockKnowledgeItemType | ""; label: string }[] = [
  { value: "", label: "全部类型" },
  { value: "sop", label: "SOP" },
  { value: "tutorial", label: "教程" },
  { value: "portfolio", label: "作品" },
  { value: "daily_digest", label: "日报" },
];

const TYPE_LABEL: Record<MockKnowledgeItemType, string> = {
  sop: "SOP",
  tutorial: "教程",
  portfolio: "作品",
  daily_digest: "日报",
};

const STATUS_LABEL: Record<MockKnowledgePublishStatus, string> = {
  draft: "草稿",
  pending_review: "待审核",
  published: "已发布",
};

const STATUS_TONE: Record<MockKnowledgePublishStatus, "neutral" | "warning" | "success"> = {
  draft: "neutral",
  pending_review: "warning",
  published: "success",
};

function formatDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export default function KnowledgeListPage(): React.ReactElement {
  const router = useRouter();
  const [keyword, setKeyword] = useState("");
  const [debouncedKeyword, setDebouncedKeyword] = useState("");
  const [itemType, setItemType] = useState<MockKnowledgeItemType | "">("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<MockKnowledgeItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const pageSize = 20;

  // 全文搜索防抖（simplify 效率审查发现：未防抖时每敲一个字符都会触发一次
  // 请求）——300ms 静默期后才把输入同步进请求依赖，输入框本身不受影响
  // （`keyword` 立即更新用于受控 input 显示，`debouncedKeyword` 延迟更新
  // 用于触发请求）。
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedKeyword(keyword), 300);
    return () => clearTimeout(timer);
  }, [keyword]);

  useEffect(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (debouncedKeyword) params.set("keyword", debouncedKeyword);
    if (itemType) params.set("itemType", itemType);
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
    fetch(`/api/knowledge/items?${params.toString()}`)
      .then((res) => res.json())
      .then((body) => {
        setItems(body.data ?? []);
        setTotal(body.meta?.total ?? 0);
      })
      .finally(() => setLoading(false));
  }, [debouncedKeyword, itemType, page]);

  const columns: TableColumn<MockKnowledgeItem>[] = useMemo(
    () => [
      { key: "title", header: "标题", render: (i) => i.title },
      { key: "type", header: "类型", width: "90px", render: (i) => TYPE_LABEL[i.itemType] },
      { key: "category", header: "分类", width: "110px", render: (i) => i.category ?? "—" },
      {
        key: "status",
        header: "状态",
        width: "100px",
        render: (i) => <Badge tone={STATUS_TONE[i.publishStatus]}>{STATUS_LABEL[i.publishStatus]}</Badge>,
      },
      {
        key: "important",
        header: "重要",
        width: "70px",
        render: (i) => (i.isImportant ? <Badge tone="danger">重要</Badge> : "—"),
      },
      { key: "updatedAt", header: "更新时间", width: "100px", render: (i) => formatDate(i.updatedAt) },
    ],
    [],
  );

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>知识库</h1>
        <p className={styles.subtitle}>SOP · 教程 · 作品/素材库，支持全文搜索</p>
      </div>

      <KnowledgeTabs />

      <div className={styles.filters}>
        <label className={`${styles.filterField} ${styles.searchField}`}>
          <span>全文搜索</span>
          <input
            type="search"
            placeholder="搜索标题或摘要"
            value={keyword}
            onChange={(e) => {
              setKeyword(e.target.value);
              setPage(1);
            }}
          />
        </label>
        <label className={styles.filterField}>
          <span>类型</span>
          <select
            value={itemType}
            onChange={(e) => {
              setItemType(e.target.value as MockKnowledgeItemType | "");
              setPage(1);
            }}
          >
            {TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {loading ? (
        <div className={styles.loading}>加载中…</div>
      ) : (
        <>
          <Table
            columns={columns}
            rows={items}
            rowKey={(i) => i.id}
            onRowClick={(i) => router.push(`/knowledge/${i.id}`)}
            emptyMessage="没有符合条件的文档"
          />
          <Pagination page={page} pageSize={pageSize} total={total} onPageChange={setPage} />
        </>
      )}
    </div>
  );
}
