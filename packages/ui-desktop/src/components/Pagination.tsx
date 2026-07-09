"use client";

// 分页条 — 《任务卡》T14 交付物（`packages/ui-desktop/src/components/Pagination.tsx`）。
// 对应《接口》§1.6 分页约定（page 默认1、pageSize 默认20上限100）。
export interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
}

export function Pagination({ page, pageSize, total, onPageChange }: PaginationProps): React.ReactElement {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "12px 4px",
        fontSize: 13,
        color: "var(--color-muted-foreground, #64748B)",
      }}
    >
      <span>
        共 {total} 条 · 第 {page}/{totalPages} 页
      </span>
      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          style={{
            padding: "6px 12px",
            borderRadius: "var(--radius-sm, 6px)",
            border: "1px solid var(--color-border, #E2E8F0)",
            background: "var(--color-card, #FFFFFF)",
            opacity: page <= 1 ? 0.45 : 1,
            cursor: page <= 1 ? "not-allowed" : "pointer",
          }}
        >
          上一页
        </button>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          style={{
            padding: "6px 12px",
            borderRadius: "var(--radius-sm, 6px)",
            border: "1px solid var(--color-border, #E2E8F0)",
            background: "var(--color-card, #FFFFFF)",
            opacity: page >= totalPages ? 0.45 : 1,
            cursor: page >= totalPages ? "not-allowed" : "pointer",
          }}
        >
          下一页
        </button>
      </div>
    </div>
  );
}
