// 统计卡片 — 《任务卡》T27 交付物（`packages/ui-desktop/src/components/StatCard.tsx`）。
// 供数据看板"异常预警/总览指标"等 L0 概览层复用；此前 T14/T21/T22 各页面
// 都手写过等价的 `summaryCard` CSS 结构（如 `equipment/equipment.module.css`
// `.summaryCard`），本组件把该重复模式收敛为共享组件（simplify 原则：三处
// 以上重复实现应收敛），并新增 `tone`/`onClick` 支持看板异常预警场景。
//
// 设计依据（ui-ux-pro-max + frontend-logic-design，诊断见任务交付报告"信息
// 架构诊断报告"）：
// - `color-not-only`：`tone` 不是唯一信号，数值本身 + `label` 文案共同传达，
//   不做纯色块无文字提示。
// - L0 概览层"一键确定性操作"：`onClick` 存在时整卡可点击直达对应 L2 列表
//   （如"逾期"卡点击跳转 `/tasks?status=...`），不塞入表单等复杂操作
//   （Anti-pattern 3：概览层塞入重操作）。
// - `visual-hierarchy`：`tone='danger'/'warning'` 用于异常预警类指标，视觉
//   优先级明显高于 `neutral`（数值颜色+左侧强调条），呼应任务卡"逾期/待派发/
//   待审核应最先被看到"的诊断要求。
export type StatCardTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface StatCardProps {
  label: string;
  value: number | string;
  tone?: StatCardTone;
  /** 补充说明文案（如"较上周 +3"），可选。 */
  hint?: string;
  /** 存在时整卡可点击（如异常预警卡跳转对应任务列表），渲染为 `<button>` 保证键盘可达。 */
  onClick?: () => void;
}

const TONE_ACCENT: Record<StatCardTone, string> = {
  neutral: "var(--color-border, #E5DACB)",
  info: "var(--color-info, #1F6F5C)",
  success: "var(--color-success, #2C7A4B)",
  warning: "var(--color-warning, #A5680C)",
  danger: "var(--color-destructive, #C0392B)",
};

const TONE_VALUE_COLOR: Record<StatCardTone, string> = {
  neutral: "var(--color-foreground, #201C16)",
  info: "var(--color-info, #1F6F5C)",
  success: "var(--color-success, #2C7A4B)",
  warning: "var(--color-warning, #A5680C)",
  danger: "var(--color-destructive, #C0392B)",
};

export function StatCard({ label, value, tone = "neutral", hint, onClick }: StatCardProps): React.ReactElement {
  const content = (
    <>
      <div style={{ fontSize: 12, color: "var(--color-muted-foreground, #6B6053)" }}>{label}</div>
      <div
        style={{
          fontSize: 28,
          fontWeight: 800,
          fontFamily: "var(--font-numeric, inherit)",
          marginTop: 4,
          color: TONE_VALUE_COLOR[tone],
        }}
      >
        {value}
      </div>
      {hint ? (
        <div style={{ fontSize: 12, color: "var(--color-muted-foreground, #6B6053)", marginTop: 4 }}>{hint}</div>
      ) : null}
    </>
  );

  const sharedStyle: React.CSSProperties = {
    flex: 1,
    textAlign: "left",
    background: "var(--color-card, #FFFDF8)",
    border: "1px solid var(--color-border, #E5DACB)",
    borderLeft: `3px solid ${TONE_ACCENT[tone]}`,
    borderRadius: "var(--radius-lg, 14px)",
    padding: "16px",
    minWidth: 160,
  };

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        style={{
          ...sharedStyle,
          cursor: "pointer",
          font: "inherit",
        }}
      >
        {content}
      </button>
    );
  }

  return <div style={sharedStyle}>{content}</div>;
}
