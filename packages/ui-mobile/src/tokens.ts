// packages/ui-mobile 设计 token（T10 ui-ux-pro-max 设计记录落地）。
// 来源：ui-ux-pro-max --design-system "enterprise internal tool productivity mobile H5"
// 定位：企业内部效率工具视觉语言（克制、专业、非社交/电商风格），配合《架构》§4.1 移动端
// "卡片化、大按钮、单手可完成"要求。仅供 packages/ui-mobile 组件与 apps/mobile-portal 使用，
// 不得被 packages/ui-desktop 或 apps/admin-console 引用（红线 R7：两端不得共用组件/断点）。

export const colors = {
  primary: "#2563EB",
  primaryDark: "#1E3A5F",
  primaryPressed: "#1D4ED8",
  success: "#059669",
  warning: "#D97706",
  danger: "#DC2626",
  background: "#F8FAFC",
  surface: "#FFFFFF",
  foreground: "#0F172A",
  muted: "#64748B",
  mutedSurface: "#F1F3F5",
  border: "#E4E7EB",
  onPrimary: "#FFFFFF",
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 48,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  pill: 999,
} as const;

export const typography = {
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
  size: {
    xs: 12,
    sm: 14,
    md: 16,
    lg: 18,
    xl: 22,
    xxl: 28,
  },
  weight: {
    regular: 400,
    medium: 500,
    semibold: 600,
    bold: 700,
  },
} as const;

export const shadow = {
  card: "0 1px 2px rgba(15,23,42,0.06), 0 1px 0 rgba(15,23,42,0.04)",
  buttonPrimary: "0 2px 8px rgba(37,99,235,0.28)",
  focusRing: "0 0 0 3px rgba(37,99,235,0.35)",
  tabActive: "0 1px 2px rgba(15,23,42,0.08)",
} as const;

/**
 * 触控尺寸基线：单手可达性（PRD §8「关键操作步骤」+《纪律》F3判据"能否单手点到、有无遮挡"）。
 * minHeight = 一般可点击元素（如 TabBar 单个tab）；minHeightLarge = 主要行动按钮 BigButton。
 * 两者均 ≥ ui-ux-pro-max 判定的移动端触控高严重度红线 44px。
 */
export const touch = {
  minHeight: 44,
  minHeightLarge: 56,
} as const;
