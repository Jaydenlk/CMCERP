"use client";

// 高风险 action 确认卡片（移动端）— 《任务卡》T33 交付物，两技能诊断落地
// （诊断结论详见 packages/ui-desktop 同名文件头注释，两端共享结论、各自实现视觉）。
//
// 移动端差异化落地：
//   - 卡片化：直接复用视觉语言层面的"独立警示卡片"（非组件复用，仅设计语言一致），
//     整卡不可点击（不同于 ui-mobile Card 的"整卡可点"模式——决策必须通过明确的
//     按钮完成，不能靠点卡片本身触发，避免单手误触即执行高风险操作）。
//   - 触屏可达性：确认/取消两个按钮均 ≥ touch.minHeightLarge(56px)，纵向堆叠
//     （而非桌面端的横排小按钮），符合"单手可达、大按钮"要求，两键间距 ≥12px
//     防误触；"取消"放在"确认"下方——PRD 安全模型强调高风险操作默认应更谨慎，
//     视觉上不让"确认"因为在更顺手的位置而被误触优先选中。
//   - 终态用整卡变色（成功=绿系描边，取消=灰系描边）+ 图标 + 加粗文案，
//     替换掉按钮区（而非仅禁用按钮），避免"点了但卡片没反应"的歧义。
import type { CSSProperties, ReactElement } from "react";
import type { ChatConfirmCardMessage } from "@mediahub/ui-shared";
import { colors, radius, spacing, typography, shadow, touch } from "../../tokens";

export interface ConfirmCardProps {
  message: ChatConfirmCardMessage;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmCard({ message, onConfirm, onCancel }: ConfirmCardProps): ReactElement {
  if (message.decision === "confirmed") {
    return <TerminalCard tone="success" text={message.confirmedText} />;
  }
  if (message.decision === "cancelled") {
    return <TerminalCard tone="cancelled" text={message.cancelledText} />;
  }

  const cardStyle: CSSProperties = {
    maxWidth: "92%",
    borderRadius: radius.lg,
    border: `2px solid ${colors.warning}`,
    background: colors.warningSurface,
    boxShadow: shadow.card,
    padding: spacing.lg,
    display: "flex",
    flexDirection: "column",
    gap: spacing.md,
  };

  return (
    <div style={{ display: "flex", justifyContent: "flex-start" }}>
      <div style={cardStyle} role="alertdialog" aria-label="需要你确认的操作">
        <div style={{ display: "flex", alignItems: "center", gap: spacing.sm }}>
          <WarningIcon />
          <span
            style={{
              fontSize: typography.size.sm,
              fontWeight: typography.weight.bold,
              color: colors.warning,
              letterSpacing: 0.3,
            }}
          >
            需要你确认
          </span>
        </div>
        <p
          style={{
            margin: 0,
            fontSize: typography.size.md,
            lineHeight: 1.55,
            color: colors.foreground,
            fontWeight: typography.weight.medium,
          }}
        >
          {message.summary}
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: spacing.sm }}>
          <button
            type="button"
            onClick={onConfirm}
            style={{
              minHeight: touch.minHeightLarge,
              borderRadius: radius.md,
              border: `1.5px solid ${colors.warning}`,
              background: colors.warning,
              color: colors.onPrimary,
              fontSize: typography.size.md,
              fontWeight: typography.weight.semibold,
              touchAction: "manipulation",
            }}
          >
            确认执行
          </button>
          <button
            type="button"
            onClick={onCancel}
            style={{
              minHeight: touch.minHeightLarge,
              borderRadius: radius.md,
              border: `1.5px solid ${colors.border}`,
              background: colors.surface,
              color: colors.foreground,
              fontSize: typography.size.md,
              fontWeight: typography.weight.medium,
              touchAction: "manipulation",
            }}
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}

function TerminalCard({ tone, text }: { tone: "success" | "cancelled"; text: string }): ReactElement {
  const palette =
    tone === "success"
      ? { bg: colors.successSurface, border: colors.success, fg: colors.success }
      : { bg: colors.mutedSurface, border: colors.muted, fg: colors.muted };

  return (
    <div style={{ display: "flex", justifyContent: "flex-start" }}>
      <div
        role="status"
        style={{
          maxWidth: "92%",
          display: "flex",
          alignItems: "center",
          gap: spacing.sm,
          borderRadius: radius.lg,
          border: `2px solid ${palette.border}`,
          background: palette.bg,
          padding: `${spacing.md}px ${spacing.lg}px`,
        }}
      >
        {tone === "success" ? <CheckIcon color={palette.fg} /> : <CancelledIcon color={palette.fg} />}
        <span
          style={{
            fontSize: typography.size.md,
            fontWeight: typography.weight.semibold,
            color: colors.foreground,
          }}
        >
          {text}
        </span>
      </div>
    </div>
  );
}

function WarningIcon(): ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 3.5 22 20.5H2L12 3.5Z"
        stroke={colors.warning}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path d="M12 10v4.5" stroke={colors.warning} strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="12" cy="17.2" r="1" fill={colors.warning} />
    </svg>
  );
}

function CheckIcon({ color }: { color: string }): ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" stroke={color} strokeWidth="1.8" />
      <path d="M8 12.5l2.5 2.5 5.5-6" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CancelledIcon({ color }: { color: string }): ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" stroke={color} strokeWidth="1.8" />
      <path d="M9 9l6 6M15 9l-6 6" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
