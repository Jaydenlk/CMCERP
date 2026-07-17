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
    background: "var(--color-primary, #D8452B)",
    color: "var(--color-on-primary, #FFFFFF)",
    border: "1px solid transparent",
    boxShadow: "var(--shadow-button-primary, 0 8px 20px rgba(216,69,43,0.28))",
  },
  secondary: {
    background: "var(--color-card, #FFFDF8)",
    color: "var(--color-foreground, #201C16)",
    border: "1px solid var(--color-border, #E5DACB)",
  },
  danger: {
    background: "var(--color-card, #FFFDF8)",
    color: "var(--color-destructive, #C0392B)",
    border: "1px solid var(--color-destructive, #C0392B)",
  },
  ghost: {
    background: "transparent",
    color: "var(--color-accent, #D8452B)",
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
        padding: "9px 17px",
        borderRadius: "var(--radius-md, 10px)",
        fontFamily: "var(--font-sans, inherit)",
        fontSize: 13,
        fontWeight: 700,
        opacity: disabled ? 0.45 : 1,
        cursor: disabled ? "not-allowed" : "pointer",
        minHeight: 38,
        boxShadow: disabled ? "none" : VARIANT_STYLES[variant].boxShadow,
      }}
    >
      {children}
    </button>
  );
}
