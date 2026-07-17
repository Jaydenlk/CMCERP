"use client";

import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { useRouter } from "next/navigation";
import { Card, colors, spacing, typography } from "@mediahub/ui-mobile";
import { readSession } from "../../../../lib/session";
import {
  EquipmentApiError,
  fetchEquipmentList,
  fetchMyBorrowRecords,
} from "../../../../lib/equipment-api-client";
import type { MockBorrowRecord, MockEquipment } from "../../../../lib/mock-equipment-data";
import { BORROW_RECORD_STATUS_LABEL, type BorrowRecordStatus } from "../../../../lib/mock-equipment-types";
import { EquipmentPageShell, ErrorBanner, TonePill } from "../_shared";

const STATUS_TONE: Record<BorrowRecordStatus, { bg: string; fg: string }> = {
  pending_approval: { bg: colors.warningSurface, fg: colors.warning },
  approved: { bg: colors.infoSurface, fg: colors.info },
  picked_up: { bg: colors.successSurface, fg: colors.success },
  returned: { bg: colors.mutedSurface, fg: colors.muted },
  overdue: { bg: colors.dangerSurface, fg: colors.danger },
  rejected: { bg: colors.dangerSurface, fg: colors.danger },
};

/**
 * 我的借还记录（L1 聚焦层，从设备台账"查看我的借还记录"入口进入）——
 * trap-6 对齐：本页只展示 `BorrowRecord.status`，不与 `Equipment.status` 混合渲染
 * 同一个 Badge。
 */
export default function BorrowRecordsPage(): ReactElement {
  const router = useRouter();
  const [records, setRecords] = useState<MockBorrowRecord[] | null>(null);
  const [equipmentMap, setEquipmentMap] = useState<Map<string, MockEquipment>>(new Map());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const session = readSession();
    if (!session) {
      router.replace("/login");
      return;
    }
    Promise.all([fetchMyBorrowRecords(), fetchEquipmentList()])
      .then(([recs, eqs]) => {
        setRecords(recs);
        setEquipmentMap(new Map(eqs.map((e) => [e.id, e])));
      })
      .catch((err) => {
        setError(err instanceof EquipmentApiError ? err.message : "借还记录加载失败，请稍后再试");
      });
  }, [router]);

  if (error) {
    return (
      <EquipmentPageShell title="我的借还记录">
        <ErrorBanner>{error}</ErrorBanner>
      </EquipmentPageShell>
    );
  }

  if (!records) {
    return (
      <EquipmentPageShell title="我的借还记录">
        <p style={{ color: colors.muted, fontSize: typography.size.sm }}>加载中…</p>
      </EquipmentPageShell>
    );
  }

  return (
    <EquipmentPageShell title="我的借还记录">
      {records.length === 0 ? (
        <Card>
          <p style={{ margin: 0, color: colors.muted, fontSize: typography.size.sm }}>
            还没有借还记录，去设备台账借一件试试
          </p>
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: spacing.md }}>
          {records.map((record) => {
            const equipment = equipmentMap.get(record.equipmentId);
            const tone = STATUS_TONE[record.status];
            return (
              <Card key={record.id}>
                <div style={{ display: "flex", flexDirection: "column", gap: spacing.sm }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: spacing.sm }}>
                    <span
                      style={{
                        fontSize: typography.size.md,
                        fontWeight: typography.weight.semibold,
                        color: colors.foreground,
                      }}
                    >
                      {equipment?.name ?? "设备信息不可用"}
                    </span>
                    <TonePill label={BORROW_RECORD_STATUS_LABEL[record.status]} bg={tone.bg} fg={tone.fg} />
                  </div>
                  <span style={{ fontSize: typography.size.sm, color: colors.muted }}>
                    {formatRange(record.requestedStartAt, record.requestedEndAt)}
                  </span>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </EquipmentPageShell>
  );
}

function formatRange(startIso: string, endIso: string): string {
  const fmt = (iso: string): string => {
    const d = new Date(iso);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(
      d.getMinutes(),
    ).padStart(2, "0")}`;
  };
  return `${fmt(startIso)} - ${fmt(endIso)}`;
}
