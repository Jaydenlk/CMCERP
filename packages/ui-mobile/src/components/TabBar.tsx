"use client";

import type { CSSProperties, ReactElement } from "react";
import { colors, radius, spacing, typography, shadow, touch } from "../tokens";

export interface TabBarItem<TKey extends string = string> {
  key: TKey;
  label: string;
}

export interface TabBarProps<TKey extends string = string> {
  items: Array<TabBarItem<TKey>>;
  activeKey: TKey;
  onChange: (key: TKey) => void;
  "aria-label"?: string;
}

/**
 * 分段式 Tab 切换器（当前用作登录页"账号登录 / 邀请码注册"切换，位置由调用方决定，
 * 组件本身不假设"顶部"或"底部"，保持单一职责——仅负责"多个互斥选项之间切换"）。
 * 每个 tab 的可点击高度 = padding(4*2) + minHeight(44) = 52px，满足移动端触控红线。
 */
export function TabBar<TKey extends string = string>({
  items,
  activeKey,
  onChange,
  "aria-label": ariaLabel,
}: TabBarProps<TKey>): ReactElement {
  const containerStyle: CSSProperties = {
    display: "flex",
    backgroundColor: colors.mutedSurface,
    borderRadius: radius.md,
    padding: spacing.xs,
    gap: spacing.xs,
  };

  return (
    <div role="tablist" aria-label={ariaLabel} style={containerStyle}>
      {items.map((item) => {
        const isActive = item.key === activeKey;
        const tabStyle: CSSProperties = {
          flex: 1,
          minHeight: touch.minHeight,
          border: "none",
          borderRadius: radius.sm,
          backgroundColor: isActive ? colors.surface : "transparent",
          color: isActive ? colors.primaryDark : colors.muted,
          fontFamily: typography.fontFamily,
          fontSize: typography.size.sm,
          fontWeight: isActive ? typography.weight.semibold : typography.weight.medium,
          boxShadow: isActive ? shadow.tabActive : "none",
          transition:
            "background-color 200ms ease-out, color 200ms ease-out, box-shadow 200ms ease-out",
          cursor: "pointer",
          touchAction: "manipulation",
        };
        return (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={isActive}
            style={tabStyle}
            onClick={() => onChange(item.key)}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
