"use client";

import { useState } from "react";
import type {
  ButtonHTMLAttributes,
  CSSProperties,
  ReactElement,
  ReactNode,
} from "react";
import { colors, radius, spacing, typography, shadow, touch } from "../tokens";

export type BigButtonVariant = "primary" | "secondary" | "danger";

export interface BigButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "style" | "className"> {
  children: ReactNode;
  variant?: BigButtonVariant;
  /** 提交中/等待异步结果时置为 true：禁用点击并显示旋转指示器（复用于登录/接单等高频提交场景）。 */
  loading?: boolean;
  /** 移动端默认整行铺满，符合"卡片化大按钮"单手操作要求；极少数并排场景可关闭。 */
  fullWidth?: boolean;
}

const VARIANT_STYLE: Record<
  BigButtonVariant,
  { bg: string; fg: string; border: string; elevated: boolean }
> = {
  primary: { bg: colors.primary, fg: colors.onPrimary, border: colors.primary, elevated: true },
  secondary: {
    bg: colors.surface,
    fg: colors.primaryDark,
    border: colors.border,
    elevated: false,
  },
  danger: { bg: colors.danger, fg: colors.onPrimary, border: colors.danger, elevated: false },
};

/**
 * 移动端"大按钮"：单手可点、按下有反馈、禁用/加载态清晰。
 * 依据 ui-ux-pro-max 设计记录：min-height 56px（≥44px 触控红线的加强版，服务"高频轻操作"）、
 * 按下 scale(0.97) 反馈、focus 态可见描边（键盘/无障碍）、禁用态 opacity 0.45 且不可点击。
 * 旋转指示器依赖宿主应用（apps/mobile-portal/src/app/globals.css）定义的
 * `@keyframes mediahub-spin`，ui-mobile 自身不携带任何 CSS 文件（骨架阶段构建管线仅 tsc，无 CSS loader）。
 */
export function BigButton({
  children,
  variant = "primary",
  loading = false,
  fullWidth = true,
  disabled,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onFocus,
  onBlur,
  ...rest
}: BigButtonProps): ReactElement {
  const [pressed, setPressed] = useState(false);
  const [focused, setFocused] = useState(false);
  const isDisabled = Boolean(disabled) || loading;
  const v = VARIANT_STYLE[variant];

  const style: CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    width: fullWidth ? "100%" : undefined,
    minHeight: touch.minHeightLarge,
    padding: `0 ${spacing.lg}px`,
    borderRadius: radius.md,
    border: `1.5px solid ${v.border}`,
    backgroundColor: v.bg,
    color: v.fg,
    fontFamily: typography.fontFamily,
    fontSize: typography.size.md,
    fontWeight: typography.weight.semibold,
    boxShadow: focused
      ? shadow.focusRing
      : v.elevated && !isDisabled
        ? shadow.buttonPrimary
        : "none",
    opacity: isDisabled ? 0.45 : 1,
    transform: pressed && !isDisabled ? "scale(0.97)" : "scale(1)",
    transition:
      "transform 150ms ease-out, box-shadow 150ms ease-out, opacity 150ms ease-out",
    cursor: isDisabled ? "not-allowed" : "pointer",
    touchAction: "manipulation",
    WebkitTapHighlightColor: "transparent",
  };

  return (
    <button
      type="button"
      disabled={isDisabled}
      aria-busy={loading || undefined}
      style={style}
      onPointerDown={(event) => {
        setPressed(true);
        onPointerDown?.(event);
      }}
      onPointerUp={(event) => {
        setPressed(false);
        onPointerUp?.(event);
      }}
      onPointerLeave={(event) => {
        setPressed(false);
        onPointerLeave?.(event);
      }}
      onFocus={(event) => {
        setFocused(true);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
      {...rest}
    >
      {loading ? <BigButtonSpinner color={v.fg} /> : null}
      <span>{children}</span>
    </button>
  );
}

function BigButtonSpinner({ color }: { color: string }): ReactElement {
  const style: CSSProperties = {
    width: 16,
    height: 16,
    borderRadius: "50%",
    border: `2px solid ${color}55`,
    borderTopColor: color,
    display: "inline-block",
    animation: "mediahub-spin 0.7s linear infinite",
  };
  return <span aria-hidden="true" style={style} />;
}
