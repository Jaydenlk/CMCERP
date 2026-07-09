// 看板/队列卡片列表 — 《任务卡》T14 交付物（`packages/ui-desktop/src/components/Board.tsx`）。
// 供审批看板等"卡片队列"型页面复用；每张卡片渲染完全由调用方通过
// `renderCard` 注入（本组件只负责网格布局与空态，不感知业务字段，单一职责）。
//
// 设计依据（frontend-logic-design L0 概览层）：看板卡片属于 L0，只做"一键确定性
// 操作"的入口展示，复杂表单/详情不应塞进卡片本身（Anti-pattern 3）。
export interface BoardProps<T> {
  items: T[];
  itemKey: (item: T) => string;
  renderCard: (item: T) => React.ReactNode;
  emptyMessage?: string;
}

export function Board<T>({ items, itemKey, renderCard, emptyMessage = "暂无待处理项" }: BoardProps<T>): React.ReactElement {
  if (items.length === 0) {
    return (
      <div
        style={{
          border: "1px dashed var(--color-border, #E2E8F0)",
          borderRadius: "var(--radius-lg, 10px)",
          padding: "48px 24px",
          textAlign: "center",
          color: "var(--color-muted-foreground, #64748B)",
          background: "var(--color-card, #FFFFFF)",
        }}
      >
        {emptyMessage}
      </div>
    );
  }

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))",
        gap: "var(--space-4, 16px)",
      }}
    >
      {items.map((item) => (
        <div key={itemKey(item)}>{renderCard(item)}</div>
      ))}
    </div>
  );
}
