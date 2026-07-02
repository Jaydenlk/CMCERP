"use client";

import type { CSSProperties, KeyboardEvent, ReactElement, ReactNode } from "react";
import { colors, radius, shadow, spacing } from "../tokens";

export interface CardProps {
  children: ReactNode;
  /** 传入则整卡可点击（如"卡片化"操作入口）；不传则为纯信息展示容器。 */
  onClick?: () => void;
  padding?: "compact" | "normal";
  style?: CSSProperties;
  "aria-label"?: string;
}

/**
 * 移动端信息容器："卡片化"承载单元（《架构》§4.1 移动端信息密度=低，卡片+大按钮）。
 * 可交互态（传入 onClick）具备 role=button + 键盘可达（Enter/Space），保证与 BigButton
 * 一致的可访问性水位，不因为"看起来像卡片"就降低交互一致性标准。
 */
export function Card({
  children,
  onClick,
  padding = "normal",
  style,
  "aria-label": ariaLabel,
}: CardProps): ReactElement {
  const isInteractive = typeof onClick === "function";

  const base: CSSProperties = {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    border: `1px solid ${colors.border}`,
    boxShadow: shadow.card,
    padding: padding === "compact" ? `${spacing.md}px` : `${spacing.lg}px`,
    touchAction: "manipulation",
    ...(isInteractive ? { cursor: "pointer" } : {}),
    ...style,
  };

  if (!isInteractive) {
    return <div style={base}>{children}</div>;
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onClick();
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      onClick={onClick}
      onKeyDown={handleKeyDown}
      style={base}
    >
      {children}
    </div>
  );
}
