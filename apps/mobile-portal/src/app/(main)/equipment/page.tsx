"use client";

import { useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import { useRouter } from "next/navigation";
import { BigButton, Card, colors, radius, spacing, typography } from "@mediahub/ui-mobile";
import { readSession } from "../../../lib/session";
import {
  EquipmentApiError,
  fetchEquipmentCategories,
  fetchEquipmentList,
} from "../../../lib/equipment-api-client";
import type { MockEquipmentCategory, MockEquipment } from "../../../lib/mock-equipment-data";
import { EQUIPMENT_STATUS_LABEL } from "../../../lib/mock-equipment-types";
import type { EquipmentTier } from "../../../lib/mock-equipment-types";
import { EQUIPMENT_TIER_TONE, EquipmentPageShell, ErrorBanner, TierBadge } from "./_shared";
import { BorrowSheet } from "./BorrowSheet";

/**
 * 设备台账（L0 概览层）—— frontend-logic-design 诊断结论：
 * 分类维度不是"按柜子/按位置"，而是按 PRD §4.5"按价值分级简化流程"这条业务规则——
 * 因为用户下一步要做的决定是"我要走哪条借用流程"，分级直接决定流程形态，
 * 这是比"设备物理分类"更根本的 MECE 切分维度（每台设备的 tier 互斥且穷尽覆盖
 * 全部 11 个类别）。
 *
 * 视觉区分（ui-ux-pro-max color-not-only 判据）：低价值区用"一键借还"绿色徽标+
 * 闪电图标，高价值区用"需拍照签字"琥珀色徽标+相机图标——颜色与图标+文字三重
 * 冗余提示，避免用户仅凭颜色误判该走哪条流程。
 */
export default function EquipmentListPage(): ReactElement {
  const router = useRouter();
  const [categories, setCategories] = useState<MockEquipmentCategory[] | null>(null);
  const [equipment, setEquipment] = useState<MockEquipment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [borrowTarget, setBorrowTarget] = useState<MockEquipment | null>(null);
  const [successText, setSuccessText] = useState<string | null>(null);

  useEffect(() => {
    const session = readSession();
    if (!session) {
      router.replace("/login");
      return;
    }
    Promise.all([fetchEquipmentCategories(), fetchEquipmentList()])
      .then(([cats, eqs]) => {
        setCategories(cats);
        setEquipment(eqs);
      })
      .catch((err) => {
        setError(err instanceof EquipmentApiError ? err.message : "设备台账加载失败，请稍后再试");
      });
  }, [router]);

  const categoryMap = useMemo(
    () => new Map(( categories ?? []).map((c) => [c.id, c])),
    [categories],
  );

  const { lowValueItems, highValueItems } = useMemo(() => {
    const low: MockEquipment[] = [];
    const high: MockEquipment[] = [];
    (equipment ?? []).forEach((item) => {
      const tier = categoryMap.get(item.categoryId)?.tier;
      if (tier === "low_value") low.push(item);
      else if (tier === "high_value") high.push(item);
    });
    return { lowValueItems: low, highValueItems: high };
  }, [equipment, categoryMap]);

  if (error) {
    return (
      <EquipmentPageShell title="设备借还">
        <ErrorBanner>{error}</ErrorBanner>
      </EquipmentPageShell>
    );
  }

  if (!categories || !equipment) {
    return (
      <EquipmentPageShell title="设备借还">
        <p style={{ color: colors.muted, fontSize: typography.size.sm }}>加载中…</p>
      </EquipmentPageShell>
    );
  }

  return (
    <EquipmentPageShell title="设备借还">
      {successText ? (
        <SuccessBanner onDismiss={() => setSuccessText(null)}>{successText}</SuccessBanner>
      ) : null}

      <TierSection
        tier="low_value"
        title="低价值 · 一键借还"
        hint="选设备 + 时间，2 步直接完成，无需审批"
        items={lowValueItems}
        categoryMap={categoryMap}
        onPick={(item) => setBorrowTarget(item)}
      />

      <TierSection
        tier="high_value"
        title="高价值 · 需拍照签字"
        hint="需上传领用状态照片与签字，提交后走审批"
        items={highValueItems}
        categoryMap={categoryMap}
        onPick={(item) => router.push(`/equipment/${item.id}/apply`)}
      />

      <BigButton variant="secondary" onClick={() => router.push("/equipment/borrow-records")}>
        查看我的借还记录
      </BigButton>

      {borrowTarget ? (
        <BorrowSheet
          equipment={borrowTarget}
          onClose={() => setBorrowTarget(null)}
          onSuccess={(text) => {
            const borrowedId = borrowTarget.id;
            setBorrowTarget(null);
            setSuccessText(text);
            // 一键借还提交成功后设备台账必然变为 borrowed（服务层契约），本地直接
            // patch 这一条即可，无需为反映单条状态变化重新拉取整份设备台账
            // （efficiency 审查发现：refetch 全量列表是浪费的网络往返）。
            setEquipment((prev) =>
              prev
                ? prev.map((e) => (e.id === borrowedId ? { ...e, status: "borrowed" } : e))
                : prev,
            );
          }}
        />
      ) : null}
    </EquipmentPageShell>
  );
}

function TierSection({
  tier,
  title,
  hint,
  items,
  categoryMap,
  onPick,
}: {
  tier: EquipmentTier;
  title: string;
  hint: string;
  items: MockEquipment[];
  categoryMap: Map<string, MockEquipmentCategory>;
  onPick: (item: MockEquipment) => void;
}): ReactElement {
  const tone = EQUIPMENT_TIER_TONE[tier];

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: spacing.sm }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: spacing.sm,
          borderLeft: `4px solid ${tone.accent}`,
          paddingLeft: spacing.sm,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column" }}>
          <h2
            style={{
              margin: 0,
              fontSize: typography.size.md,
              fontWeight: typography.weight.semibold,
              color: colors.foreground,
            }}
          >
            {title}
          </h2>
          <p style={{ margin: 0, fontSize: typography.size.xs, color: colors.muted }}>{hint}</p>
        </div>
      </div>

      {items.length === 0 ? (
        <Card padding="compact">
          <p style={{ margin: 0, color: colors.muted, fontSize: typography.size.sm }}>
            暂时没有这一类设备
          </p>
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: spacing.sm }}>
          {items.map((item) => {
            const category = categoryMap.get(item.categoryId);
            const canBorrow = item.status === "available";
            return (
              <EquipmentRow
                key={item.id}
                item={item}
                categoryName={category?.name ?? "未分类"}
                tier={tier}
                canBorrow={canBorrow}
                onPick={() => onPick(item)}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}

function EquipmentRow({
  item,
  categoryName,
  tier,
  canBorrow,
  onPick,
}: {
  item: MockEquipment;
  categoryName: string;
  tier: EquipmentTier;
  canBorrow: boolean;
  onPick: () => void;
}): ReactElement {
  return (
    <Card
      onClick={canBorrow ? onPick : undefined}
      aria-label={`${item.name}，${EQUIPMENT_STATUS_LABEL[item.status]}`}
      style={!canBorrow ? { opacity: 0.6 } : undefined}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: spacing.sm }}>
        <div style={{ display: "flex", flexDirection: "column", gap: spacing.xs, flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: spacing.sm }}>
            <TierBadge tier={tier} />
            <span
              style={{
                fontSize: typography.size.md,
                fontWeight: typography.weight.semibold,
                color: colors.foreground,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {item.name}
            </span>
          </div>
          <span style={{ fontSize: typography.size.xs, color: colors.muted }}>
            {categoryName} · {item.assetNo}
            {item.location ? ` · ${item.location}` : ""}
          </span>
        </div>
        <StatusPill canBorrow={canBorrow} label={EQUIPMENT_STATUS_LABEL[item.status]} />
      </div>
    </Card>
  );
}

function StatusPill({ canBorrow, label }: { canBorrow: boolean; label: string }): ReactElement {
  return (
    <span
      style={{
        fontSize: typography.size.xs,
        fontWeight: typography.weight.medium,
        color: canBorrow ? colors.success : colors.muted,
        whiteSpace: "nowrap",
        flexShrink: 0,
      }}
    >
      {label}
    </span>
  );
}

function SuccessBanner({
  children,
  onDismiss,
}: {
  children: React.ReactNode;
  onDismiss: () => void;
}): ReactElement {
  return (
    <div
      role="status"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: spacing.sm,
        backgroundColor: colors.successSurface,
        border: `1px solid ${colors.success}55`,
        color: colors.foreground,
        borderRadius: radius.md,
        padding: `${spacing.sm}px ${spacing.md}px`,
        fontSize: typography.size.sm,
      }}
    >
      <span>{children}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="关闭提示"
        style={{
          border: "none",
          background: "none",
          color: colors.success,
          fontSize: typography.size.md,
          cursor: "pointer",
          padding: 0,
          lineHeight: 1,
        }}
      >
        ×
      </button>
    </div>
  );
}
