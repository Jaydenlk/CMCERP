"use client";

import { useState } from "react";
import type { ReactElement } from "react";
import { BigButton, colors, radius, spacing, typography } from "@mediahub/ui-mobile";
import { EquipmentApiError, submitBorrowRequest } from "../../../lib/equipment-api-client";
import type { MockEquipment } from "../../../lib/mock-equipment-data";

export interface BorrowSheetProps {
  equipment: MockEquipment;
  onClose: () => void;
  onSuccess: (successText: string) => void;
}

type DurationOption = "today_half_day" | "today_full_day" | "tomorrow_full_day";

const DURATION_OPTIONS: Array<{ key: DurationOption; label: string }> = [
  { key: "today_half_day", label: "今天，半天" },
  { key: "today_full_day", label: "今天，一整天" },
  { key: "tomorrow_full_day", label: "明天，一整天" },
];

/** [daysOffset从今天, 开始时, 结束时] —— 三个预设时长的唯一数据来源，替代原先三段重复的分支。 */
const DURATION_RANGE: Record<DurationOption, [daysOffset: number, startHour: number, endHour: number]> = {
  today_half_day: [0, 9, 13],
  today_full_day: [0, 9, 21],
  tomorrow_full_day: [1, 9, 21],
};

function resolveRange(option: DurationOption): { startAt: string; endAt: string } {
  const [daysOffset, startHour, endHour] = DURATION_RANGE[option];
  const buildAt = (hour: number): Date => {
    const d = new Date();
    d.setDate(d.getDate() + daysOffset);
    d.setHours(hour, 0, 0, 0);
    return d;
  };
  return { startAt: buildAt(startHour).toISOString(), endAt: buildAt(endHour).toISOString() };
}

/**
 * 低价值设备"一键借还"——PRD §4.5/§8 硬约束：严格 2 步（①选时间段 ②提交）。
 * 不引入日期选择器等重组件：低价值周转场景高频且短时，三个预设时长选项
 * 覆盖绝大多数真实用例（KISS 原则，能选就不填——PRD §7 防呆设计"能选就不填、
 * 能说就不打"）。选中即高亮，"确认借用"按钮即为第 2 步，点击后直接提交，
 * 中间不经过任何额外确认弹窗（否则变成 3 步，逼近硬约束边界且无必要——
 * 一键借还场景后果可逆，不需要"二次确认"这类破坏性操作才需要的防护）。
 */
export function BorrowSheet({ equipment, onClose, onSuccess }: BorrowSheetProps): ReactElement {
  const [selected, setSelected] = useState<DurationOption | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (): Promise<void> => {
    if (!selected) return;
    setSubmitting(true);
    setError(null);
    try {
      const { startAt, endAt } = resolveRange(selected);
      await submitBorrowRequest({
        equipmentId: equipment.id,
        requestedStartAt: startAt,
        requestedEndAt: endAt,
      });
      onSuccess(`${equipment.name} 借用成功，记得按时归还`);
    } catch (err) {
      setError(err instanceof EquipmentApiError ? err.message : "提交失败，请稍后再试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`借用 ${equipment.name}`}
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "rgba(15,23,42,0.5)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        zIndex: 1000,
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 480,
          backgroundColor: colors.surface,
          borderTopLeftRadius: radius.lg,
          borderTopRightRadius: radius.lg,
          padding: spacing.xl,
          paddingBottom: spacing.xxl,
          display: "flex",
          flexDirection: "column",
          gap: spacing.lg,
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <h2 style={{ margin: 0, fontSize: typography.size.lg, color: colors.foreground }}>
            一键借还 · {equipment.name}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="取消"
            style={{
              border: "none",
              background: "none",
              color: colors.muted,
              fontSize: typography.size.lg,
              cursor: "pointer",
              lineHeight: 1,
              padding: spacing.xs,
            }}
          >
            ×
          </button>
        </div>

        <p style={{ margin: 0, color: colors.muted, fontSize: typography.size.sm }}>
          第 1 步：选时间；第 2 步：确认借用，无需照片/签字。
        </p>

        <div style={{ display: "flex", flexDirection: "column", gap: spacing.sm }}>
          {DURATION_OPTIONS.map((opt) => {
            const isActive = selected === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => setSelected(opt.key)}
                style={{
                  minHeight: 48,
                  textAlign: "left",
                  padding: `0 ${spacing.md}px`,
                  borderRadius: radius.md,
                  border: `1.5px solid ${isActive ? colors.success : colors.border}`,
                  backgroundColor: isActive ? colors.successSurface : colors.surface,
                  color: isActive ? colors.success : colors.foreground,
                  fontSize: typography.size.md,
                  fontWeight: isActive ? typography.weight.semibold : typography.weight.regular,
                  cursor: "pointer",
                  touchAction: "manipulation",
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {error ? (
          <p
            role="alert"
            style={{ margin: 0, color: colors.danger, fontSize: typography.size.sm }}
          >
            {error}
          </p>
        ) : null}

        <BigButton onClick={handleSubmit} disabled={!selected} loading={submitting}>
          确认借用
        </BigButton>
      </div>
    </div>
  );
}
