// 状态标签 — 《任务卡》T14 交付物（`packages/ui-desktop/src/components/Badge.tsx`）。
//
// 设计依据：ui-ux-pro-max Quick Reference `color-not-only`——功能色不得只靠颜色
// 传达含义，因此本组件强制要求 `tone` 与文本一起出现（不做纯色圆点/无文案徽标）。
export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface BadgeProps {
  tone?: BadgeTone;
  children: React.ReactNode;
}

const TONE_STYLES: Record<BadgeTone, { bg: string; fg: string }> = {
  neutral: { bg: "var(--color-muted, #E8ECF1)", fg: "var(--color-muted-foreground, #64748B)" },
  info: { bg: "#E0F2FE", fg: "#0369A1" },
  success: { bg: "#DCFCE7", fg: "#15803D" },
  warning: { bg: "#FEF3C7", fg: "#B45309" },
  danger: { bg: "var(--color-destructive-bg, #FEF2F2)", fg: "var(--color-destructive, #DC2626)" },
};

export function Badge({ tone = "neutral", children }: BadgeProps): React.ReactElement {
  const style = TONE_STYLES[tone];
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: "2px 10px",
        borderRadius: "var(--radius-sm, 6px)",
        fontSize: 12,
        fontWeight: 600,
        background: style.bg,
        color: style.fg,
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </span>
  );
}
