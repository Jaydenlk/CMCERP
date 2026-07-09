// 条形图 — 《任务卡》T27 交付物（`packages/ui-desktop/src/components/BarChart.tsx`）。
// 供数据看板"任务总览/设备使用/人员负载/贡献排行"等分类对比场景复用；
// 沿用 `LineChart.tsx`（T22 交付物）的既定手法：不引入图表库依赖（KISS 原则），
// 原生 SVG 手写，视觉隐藏但可达的数据表兜底。
//
// 设计依据（ui-ux-pro-max Quick Reference §10 Charts & Data）：
// - `chart-type`：分类对比数据用条形图（"comparison → bar"），区别于
//   `LineChart` 承载的趋势类数据，两者互补覆盖看板"多维度图表"要求。
// - `data-table`：同 `LineChart`，渲染视觉隐藏的无障碍数据表。
// - `color-not-only`：每根条形右侧直接标注数值（`direct-labeling`），不仅靠
//   长度传达。
// - `no-pie-overuse`：看板类目均可能 >5 项（如任务状态 11 种），条形图横向
//   排列在类目数较多时仍可读，优于饼图。
// - `gridline-subtle`：零基线用低对比度灰。
// - `empty-data-state`：无数据时渲染有意义空态，不留空坐标轴。
export interface BarChartItem {
  label: string;
  value: number;
  /** 单根条形语气色，缺省沿用强调色；用于"逾期"等需要突出的类目。 */
  tone?: "neutral" | "info" | "warning" | "danger";
}

export interface BarChartProps {
  items: BarChartItem[];
  title: string;
  unit?: string;
  emptyMessage?: string;
  /** 每根条形的像素高度（含间距），用于控制整体图表高度。 */
  barHeight?: number;
}

const TONE_COLOR: Record<NonNullable<BarChartItem["tone"]>, string> = {
  neutral: "var(--color-muted-foreground, #64748B)",
  info: "#0369A1",
  warning: "#B45309",
  danger: "var(--color-destructive, #DC2626)",
};

const WIDTH = 640;

export function BarChart({
  items,
  title,
  unit = "",
  emptyMessage = "暂无数据",
  barHeight = 28,
}: BarChartProps): React.ReactElement {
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

  const labelWidth = 120;
  const valueWidth = 56;
  const padding = { top: 8, right: 8, bottom: 8, left: labelWidth };
  const plotWidth = WIDTH - padding.left - padding.right - valueWidth;
  const height = items.length * barHeight + padding.top + padding.bottom;
  const maxValue = Math.max(...items.map((i) => i.value), 1);

  return (
    <div>
      <svg
        role="img"
        aria-label={`${title}条形图，共 ${items.length} 项`}
        viewBox={`0 0 ${WIDTH} ${height}`}
        style={{ width: "100%", height: "auto", display: "block" }}
      >
        {items.map((item, i) => {
          const barW = maxValue > 0 ? (item.value / maxValue) * plotWidth : 0;
          const y = padding.top + i * barHeight;
          const color = TONE_COLOR[item.tone ?? "info"];
          return (
            <g key={`${item.label}-${i}`}>
              <text
                x={padding.left - 8}
                y={y + barHeight / 2 - 6}
                textAnchor="end"
                dominantBaseline="middle"
                fontSize={12}
                fill="var(--color-muted-foreground, #64748B)"
              >
                {item.label}
              </text>
              <line
                x1={padding.left}
                y1={y + barHeight / 2 - 6}
                x2={WIDTH - valueWidth}
                y2={y + barHeight / 2 - 6}
                stroke="#E2E8F0"
                strokeWidth={1}
              />
              <rect
                x={padding.left}
                y={y}
                width={Math.max(barW, item.value > 0 ? 2 : 0)}
                height={barHeight - 12}
                fill={color}
                rx={3}
              >
                <title>
                  {item.label}：{item.value}
                  {unit}
                </title>
              </rect>
              <text
                x={padding.left + barW + 6}
                y={y + (barHeight - 12) / 2}
                dominantBaseline="middle"
                fontSize={12}
                fontWeight={700}
                fill="var(--color-foreground, #020617)"
              >
                {item.value}
                {unit}
              </text>
            </g>
          );
        })}
      </svg>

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
            <th>类目</th>
            <th>数值{unit ? `（${unit}）` : ""}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, i) => (
            <tr key={i}>
              <td>{item.label}</td>
              <td>{item.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
