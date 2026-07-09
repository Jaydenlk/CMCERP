"use client";

// 数据表格 — 《任务卡》T14 交付物（`packages/ui-desktop/src/components/Table.tsx`）。
// 桌面端信息密度高的核心承载组件（《架构》§4.1），供任务列表/审批看板等业务
// 页面复用；本组件只负责"渲染 + 行选择"，不感知具体业务字段语义（单一职责，
// 开发原则第1条），列定义由调用方通过 `columns` 传入。
//
// 设计依据（ui-ux-pro-max Quick Reference）：
// - `data-density`：桌面表格允许比移动端更高密度，但仍需可读行高（此处 44px，
//   与 `touch-target-size` 桌面等效基线对齐，鼠标点击同样受益）。
// - `sortable-table`：本骨架暂不支持排序（业务页面未要求），列头保持纯文本。
// - `empty-states`：无数据时渲染 `emptyMessage`，不留空白表格。
export interface TableColumn<T> {
  key: string;
  header: string;
  width?: string;
  render: (row: T) => React.ReactNode;
}

export interface TableProps<T> {
  columns: TableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  emptyMessage?: string;
  /** 传入后表格左侧渲染勾选框列，用于批量操作场景（《架构》§4.3 判据）。 */
  selectable?: boolean;
  selectedKeys?: Set<string>;
  onToggleRow?: (key: string) => void;
  onToggleAll?: (checked: boolean) => void;
  /** 行点击回调（如跳转详情），与勾选框点击互不冲突（勾选框会阻止事件冒泡）。 */
  onRowClick?: (row: T) => void;
}

export function Table<T>({
  columns,
  rows,
  rowKey,
  emptyMessage = "暂无数据",
  selectable = false,
  selectedKeys,
  onToggleRow,
  onToggleAll,
  onRowClick,
}: TableProps<T>): React.ReactElement {
  const allChecked = selectable && rows.length > 0 && rows.every((r) => selectedKeys?.has(rowKey(r)));

  return (
    <div
      style={{
        border: "1px solid var(--color-border, #E2E8F0)",
        borderRadius: "var(--radius-lg, 10px)",
        // `overflow-x: auto`（非 hidden）——桌面端信息密度高的表格在窄视口
        // （如移动浏览器直接访问本页，任务卡 T14 要求"至少可查看"）下不得裁切
        // 内容，允许横向滚动查看完整列（ui-ux-pro-max Quick Reference
        // `horizontal-scroll`：内容需在自身容器内滚动，不得整体裁切）。
        overflowX: "auto",
        overflowY: "hidden",
        background: "var(--color-card, #FFFFFF)",
      }}
    >
      <table style={{ width: "100%", minWidth: 560, borderCollapse: "collapse", fontSize: 13 }}>
        <thead>
          <tr style={{ background: "var(--color-muted, #E8ECF1)" }}>
            {selectable ? (
              <th style={{ width: 40, padding: "10px 12px", textAlign: "left" }}>
                <input
                  type="checkbox"
                  aria-label="全选本页"
                  checked={allChecked}
                  onChange={(e) => onToggleAll?.(e.target.checked)}
                />
              </th>
            ) : null}
            {columns.map((col) => (
              <th
                key={col.key}
                style={{
                  width: col.width,
                  padding: "10px 12px",
                  textAlign: "left",
                  fontWeight: 600,
                  color: "var(--color-muted-foreground, #64748B)",
                  whiteSpace: "nowrap",
                }}
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td
                colSpan={columns.length + (selectable ? 1 : 0)}
                style={{ padding: "40px 12px", textAlign: "center", color: "var(--color-muted-foreground, #64748B)" }}
              >
                {emptyMessage}
              </td>
            </tr>
          ) : (
            rows.map((row) => {
              const key = rowKey(row);
              const checked = selectedKeys?.has(key) ?? false;
              return (
                <tr
                  key={key}
                  onClick={() => onRowClick?.(row)}
                  style={{
                    borderTop: "1px solid var(--color-border, #E2E8F0)",
                    cursor: onRowClick ? "pointer" : "default",
                    minHeight: 44,
                  }}
                >
                  {selectable ? (
                    <td style={{ padding: "10px 12px" }} onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label="选择此行"
                        checked={checked}
                        onChange={() => onToggleRow?.(key)}
                      />
                    </td>
                  ) : null}
                  {columns.map((col) => (
                    <td key={col.key} style={{ padding: "10px 12px", verticalAlign: "middle" }}>
                      {col.render(row)}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
