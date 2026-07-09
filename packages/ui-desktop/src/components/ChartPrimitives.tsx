// 图表共用基础件 — 《任务卡》T27 交付物（`packages/ui-desktop/src/components/ChartPrimitives.tsx`）。
// 提炼自 `LineChart.tsx`（T22）已建立的两处结构：空态占位块、视觉隐藏但屏幕
// 阅读器可达的数据表兜底（simplify 审查发现：`Board.tsx`/`LineChart.tsx`/
// `BarChart.tsx` 三处几乎逐字重复这两段样式，收敛为共享件，供本包内新增图表
// 类型复用，不再逐个复制）。
//
// 本文件不导出到 `index.ts`（非业务消费方直接使用的公开 API，只在包内部
// 图表组件之间复用），保持 `packages/ui-desktop` 对外表面积不变。
export interface ChartEmptyStateProps {
  message: string;
}

/** 图表无数据时的占位块——沿用 `LineChart.tsx`/`Board.tsx` 既定视觉语言（虚线边框+居中文案）。 */
export function ChartEmptyState({ message }: ChartEmptyStateProps): React.ReactElement {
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
      {message}
    </div>
  );
}

export interface AccessibleDataTableProps {
  caption: string;
  columnHeaders: [string, string];
  rows: Array<[string, string | number]>;
}

/**
 * 图表本身对屏幕阅读器不友好，必须提供表格替代（ui-ux-pro-max `data-table`
 * 判据）——视觉上收起为 1px 但屏幕阅读器/键盘导航仍可达，不用
 * `display:none`/`visibility:hidden`（那样屏幕阅读器也读不到）。
 */
export function AccessibleDataTable({ caption, columnHeaders, rows }: AccessibleDataTableProps): React.ReactElement {
  return (
    <table
      style={{
        position: "absolute",
        width: 1,
        height: 1,
        padding: 0,
        margin: -1,
        overflow: "hidden",
        clip: "rect(0,0,0,0)",
        whiteSpace: "nowrap",
        border: 0,
      }}
    >
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th>{columnHeaders[0]}</th>
          <th>{columnHeaders[1]}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i}>
            <td>{row[0]}</td>
            <td>{row[1]}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
