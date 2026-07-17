// 折线图 — 《任务卡》T22 交付物（`packages/ui-desktop/src/components/LineChart.tsx`）。
// 供个人贡献曲线复用；不引入图表库依赖（KISS 原则，单一图表类型不值得引入
// 整套图表库），用原生 SVG 手写折线路径。
//
// 设计依据（ui-ux-pro-max Quick Reference §10 Charts & Data）：
// - `chart-type`：趋势数据用折线图（"trend → line"），贡献度曲线属趋势类。
// - `data-table`：图表本身对屏幕阅读器不友好，必须提供表格替代——本组件渲染
//   一个视觉隐藏（不是 display:none，保留屏幕阅读器可达）的 `<table>` 兜底。
// - `tooltip-on-interact`：数据点 hover/focus 显示精确数值（原生 `<title>` +
//   可聚焦 `<circle>`，无需额外 JS 状态机，KISS）。
// - `empty-data-state`：无数据时渲染有意义的空态文案，不留空坐标轴。
// - `color-not-only`：数值不只靠折线颜色传达，末尾数据点旁直接标注数值
//   （`direct-labeling`：小数据集直接标值优于图例来回对照）。
// - `gridline-subtle`：网格线用低对比度灰，不与数据线competing。
export interface LineChartPoint {
  /** X 轴标签（如日期），仅用于展示与无障碍表格，不参与几何计算之外的用途。 */
  label: string;
  value: number;
}

export interface LineChartProps {
  points: LineChartPoint[];
  /** 图表标题，用于 `aria-label` 与无障碍表格表头，不在视觉上重复展示（由调用页面自行渲染标题）。 */
  title: string;
  /** Y 轴单位文案，如"分"，仅用于数值格式化展示。 */
  unit?: string;
  emptyMessage?: string;
  height?: number;
}

const WIDTH = 640;

interface ChartCoord {
  x: number;
  y: number;
  point: LineChartPoint;
}

/** 数组保证非空时取末尾元素——`noUncheckedIndexedAccess` 下 `arr[arr.length-1]`
 * 仍会被推断为可能 `undefined`，用这个小helper 把"调用方已保证非空"这件事
 * 收敛到一处，避免调用点散落非空断言。 */
function lastOf<T>(arr: readonly T[], fallback: T): T {
  return arr.length > 0 ? arr[arr.length - 1] ?? fallback : fallback;
}

export function LineChart({
  points,
  title,
  unit = "",
  emptyMessage = "暂无数据",
  height = 220,
}: LineChartProps): React.ReactElement {
  const firstPoint = points[0];
  if (!firstPoint) {
    return (
      <div
        style={{
          border: "1px dashed var(--color-border, #E5DACB)",
          borderRadius: "var(--radius-lg, 14px)",
          padding: "48px 24px",
          textAlign: "center",
          color: "var(--color-muted-foreground, #6B6053)",
          background: "var(--color-card, #FFFDF8)",
        }}
      >
        {emptyMessage}
      </div>
    );
  }

  const padding = { top: 20, right: 48, bottom: 32, left: 16 };
  const plotWidth = WIDTH - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;

  const values = points.map((p) => p.value);
  const maxValue = Math.max(...values, 0);
  const minValue = Math.min(...values, 0);
  const valueRange = maxValue - minValue || 1;

  const stepX = points.length > 1 ? plotWidth / (points.length - 1) : 0;
  const coords: ChartCoord[] = points.map((p, i) => {
    const x = padding.left + (points.length > 1 ? i * stepX : plotWidth / 2);
    const y = padding.top + plotHeight - ((p.value - minValue) / valueRange) * plotHeight;
    return { x, y, point: p };
  });

  const pathD = coords.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(" ");
  const zeroY = padding.top + plotHeight - ((0 - minValue) / valueRange) * plotHeight;

  const lastPoint = lastOf(points, firstPoint);
  const lastCoord = lastOf(coords, coords[0] ?? { x: padding.left, y: zeroY, point: firstPoint });

  return (
    <div>
      <svg
        role="img"
        aria-label={`${title}折线图，${points.length} 个数据点，最新值 ${lastPoint.value}${unit}`}
        viewBox={`0 0 ${WIDTH} ${height}`}
        style={{ width: "100%", height: "auto", display: "block" }}
      >
        {/* 网格基线（0 值参考线，低对比度） */}
        <line
          x1={padding.left}
          y1={zeroY}
          x2={WIDTH - padding.right}
          y2={zeroY}
          stroke="var(--color-border, #E5DACB)"
          strokeWidth={1}
        />
        {/* 趋势线用辅色深青（非品牌朱红——朱红专留给主 CTA/强调，旗舰页原型贡献曲线同用 #1F6F5C）。 */}
        <path d={pathD} fill="none" stroke="var(--color-info, #1F6F5C)" strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />
        {coords.map((c, i) => (
          <circle key={i} cx={c.x} cy={c.y} r={4} fill="var(--color-info, #1F6F5C)" tabIndex={0}>
            <title>
              {c.point.label}：{c.point.value}
              {unit}
            </title>
          </circle>
        ))}
        {/* 末尾数据点直接标值（direct-labeling，小数据集优于图例来回对照） */}
        <text
          x={lastCoord.x}
          y={lastCoord.y - 10}
          textAnchor="end"
          fontSize={12}
          fontWeight={700}
          fontFamily="var(--font-numeric, inherit)"
          fill="var(--color-foreground, #201C16)"
        >
          {lastCoord.point.value}
          {unit}
        </text>
        {/* X 轴首尾标签，避免密集刻度在窄容器下重叠 */}
        <text x={padding.left} y={height - 8} fontSize={11} fill="var(--color-muted-foreground, #6B6053)">
          {firstPoint.label}
        </text>
        <text
          x={WIDTH - padding.right}
          y={height - 8}
          textAnchor="end"
          fontSize={11}
          fill="var(--color-muted-foreground, #6B6053)"
        >
          {lastPoint.label}
        </text>
      </svg>

      {/* 无障碍数据表兜底（`data-table` 判据）：视觉上收起为 1px，但屏幕阅读器与键盘导航仍可达，
          不用 display:none/visibility:hidden（那样屏幕阅读器也读不到）。 */}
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
        <caption>{title}</caption>
        <thead>
          <tr>
            <th>时间</th>
            <th>数值{unit ? `（${unit}）` : ""}</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p, i) => (
            <tr key={i}>
              <td>{p.label}</td>
              <td>{p.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
