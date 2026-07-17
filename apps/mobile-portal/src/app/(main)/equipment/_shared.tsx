"use client";

// 设备模块页面共享外壳/展示组件 —— 收拢 equipment/page.tsx、borrow-records/page.tsx、
// [id]/apply/page.tsx 三处原本各自复制的 PageShell/Banner/Badge 渲染逻辑（simplify
// 审查发现的三重复制，统一到本文件）。仅供 equipment/ 目录下页面使用。
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { colors, radius, spacing, typography } from "@mediahub/ui-mobile";
import { EQUIPMENT_TIER_LABEL, type EquipmentTier } from "../../../lib/mock-equipment-types";

/** 设备分级的色调映射（tone 的唯一来源）。 */
export const EQUIPMENT_TIER_TONE: Record<EquipmentTier, { bg: string; fg: string; accent: string }> = {
  low_value: { bg: colors.successSurface, fg: colors.success, accent: colors.success },
  high_value: { bg: colors.warningSurface, fg: colors.warning, accent: colors.warning },
};

const TIER_FLOW_LABEL: Record<EquipmentTier, string> = {
  low_value: "一键借还",
  high_value: "需拍照签字",
};

/**
 * 分级徽标（颜色+图标+文字三重冗余，唯一实现，供设备列表与其他页面共用）——
 * ui-ux-pro-max color-not-only 判据：禁止仅凭颜色区分两条流程。
 */
export function TierBadge({ tier }: { tier: EquipmentTier }): ReactElement {
  const tone = EQUIPMENT_TIER_TONE[tier];
  const isLow = tier === "low_value";
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: "2px 8px",
        borderRadius: radius.pill,
        backgroundColor: tone.bg,
        color: tone.fg,
        fontSize: typography.size.xs,
        fontWeight: typography.weight.semibold,
        whiteSpace: "nowrap",
        flexShrink: 0,
      }}
    >
      <TierBadgeIcon isLow={isLow} color={tone.fg} />
      {EQUIPMENT_TIER_LABEL[tier]} · {TIER_FLOW_LABEL[tier]}
    </span>
  );
}

function TierBadgeIcon({ isLow, color }: { isLow: boolean; color: string }): ReactElement {
  const common = { width: 12, height: 12, viewBox: "0 0 24 24", fill: "none", stroke: color, strokeWidth: 2.2 };
  if (isLow) {
    return (
      <svg {...common} aria-hidden="true">
        <path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg {...common} aria-hidden="true">
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="12" cy="13.5" r="3.2" />
    </svg>
  );
}

export function EquipmentPageShell({
  title,
  tint,
  children,
}: {
  title: string;
  tint?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <main
      style={{
        padding: spacing.xl,
        display: "flex",
        flexDirection: "column",
        gap: spacing.lg,
        fontFamily: typography.fontFamily,
        maxWidth: 480,
        marginLeft: "auto",
        marginRight: "auto",
        backgroundColor: tint,
        minHeight: tint ? "100dvh" : undefined,
      }}
    >
      <h1
        style={{
          margin: 0,
          fontSize: typography.size.xl,
          fontWeight: typography.weight.bold,
          fontFamily: typography.fontFamilyDisplay,
          color: colors.foreground,
        }}
      >
        {title}
      </h1>
      {children}
    </main>
  );
}

export function ErrorBanner({ children }: { children: ReactNode }): ReactElement {
  return (
    <div
      role="alert"
      style={{
        backgroundColor: colors.dangerSurface,
        border: `1px solid ${colors.danger}55`,
        color: colors.foreground,
        borderRadius: radius.md,
        padding: `${spacing.sm}px ${spacing.md}px`,
        fontSize: typography.size.sm,
      }}
    >
      {children}
    </div>
  );
}

/** 统一色徽（状态/分级共用同一渲染规则），label 内容各自传入即可。 */
export function TonePill({ label, bg, fg }: { label: string; bg: string; fg: string }): ReactElement {
  const style: CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    padding: "2px 8px",
    borderRadius: radius.pill,
    backgroundColor: bg,
    color: fg,
    fontSize: typography.size.xs,
    fontWeight: typography.weight.semibold,
    whiteSpace: "nowrap",
    flexShrink: 0,
  };
  return (
    <span style={style} role="status">
      {label}
    </span>
  );
}
