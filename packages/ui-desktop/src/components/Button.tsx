// 通用按钮 — 《任务卡》T14 交付物（`packages/ui-desktop/src/components/Button.tsx`）。
// 单一职责：只负责视觉与禁用态展示，不感知业务语义；`variant='danger'` 用于
// 破坏性操作（ui-ux-pro-max `destructive-emphasis`：危险操作需与常规操作视觉分离）。
export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";

export interface ButtonProps {
  children: React.ReactNode;
  variant?: ButtonVariant;
  type?: "button" | "submit";
  disabled?: boolean;
  onClick?: () => void;
  title?: string;
}

const VARIANT_STYLES: Record<ButtonVariant, React.CSSProperties> = {
  primary: {
    background: "var(--color-primary, #0F172A)",
    color: "var(--color-on-primary, #FFFFFF)",
    border: "1px solid transparent",
  },
  secondary: {
    background: "var(--color-card, #FFFFFF)",
    color: "var(--color-foreground, #020617)",
    border: "1px solid var(--color-border, #E2E8F0)",
  },
  danger: {
    background: "var(--color-destructive-bg, #FEF2F2)",
    color: "var(--color-destructive, #DC2626)",
    border: "1px solid var(--color-destructive, #DC2626)",
  },
  ghost: {
    background: "transparent",
    color: "var(--color-accent, #0369A1)",
    border: "1px solid transparent",
  },
};

export function Button({
  children,
  variant = "secondary",
  type = "button",
  disabled = false,
  onClick,
  title,
}: ButtonProps): React.ReactElement {
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      title={title}
      style={{
        ...VARIANT_STYLES[variant],
        padding: "8px 16px",
        borderRadius: "var(--radius-md, 8px)",
        fontSize: 13,
        fontWeight: 600,
        opacity: disabled ? 0.45 : 1,
        cursor: disabled ? "not-allowed" : "pointer",
        minHeight: 36,
      }}
    >
      {children}
    </button>
  );
}
