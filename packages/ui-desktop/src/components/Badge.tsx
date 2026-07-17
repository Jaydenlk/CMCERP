// 状态标签 — 《任务卡》T14 交付物（`packages/ui-desktop/src/components/Badge.tsx`）。
//
// 设计依据：ui-ux-pro-max Quick Reference `color-not-only`——功能色不得只靠颜色
// 传达含义，因此本组件强制要求 `tone` 与文本一起出现（不做纯色圆点/无文案徽标）。
//
// 视觉收口（波G）：五档语义色改经 `--color-info/-success/-warning/-danger` +
// 对应 `-bg` token（此前 info/success/warning 直接写死 hex，绕过 token 单一源，
// 已改正）；形状改胶囊（`--radius-pill`），对齐旗舰页原型状态 chip
// （`工作台首页.dc.html`"进行中"/"待审核"等状态标签均为 999px 圆角）。
export type BadgeTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface BadgeProps {
  tone?: BadgeTone;
  children: React.ReactNode;
  /** 状态 chip 前置圆点（旗舰页原型状态标签的既定语言），默认不显示，纯语气标签（如"高"/"紧急"）不需要。 */
  dot?: boolean;
}

const TONE_STYLES: Record<BadgeTone, { bg: string; fg: string }> = {
  neutral: { bg: "var(--color-muted, #EDE6DA)", fg: "var(--color-muted-foreground, #6B6053)" },
  info: { bg: "var(--color-info-bg, #DCEBE6)", fg: "var(--color-info, #1F6F5C)" },
  success: { bg: "var(--color-success-bg, #E5F0E7)", fg: "var(--color-success, #2C7A4B)" },
  warning: { bg: "var(--color-warning-bg, #F4E6C9)", fg: "var(--color-warning, #A5680C)" },
  danger: { bg: "var(--color-destructive-bg, #F3DDD7)", fg: "var(--color-destructive, #C0392B)" },
};

export function Badge({ tone = "neutral", children, dot = false }: BadgeProps): React.ReactElement {
  const style = TONE_STYLES[tone];
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        padding: "3px 10px",
        borderRadius: "var(--radius-pill, 999px)",
        fontSize: 12,
        fontWeight: 700,
        fontFamily: "var(--font-sans, inherit)",
        background: style.bg,
        color: style.fg,
        whiteSpace: "nowrap",
      }}
    >
      {dot ? (
        <span
          aria-hidden="true"
          style={{ width: 6, height: 6, borderRadius: "50%", background: "currentColor", opacity: 0.85 }}
        />
      ) : null}
      {children}
    </span>
  );
}
