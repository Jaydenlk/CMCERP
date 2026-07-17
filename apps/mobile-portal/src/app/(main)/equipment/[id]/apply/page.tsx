"use client";

import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { useParams, useRouter } from "next/navigation";
import { BigButton, Card, colors, spacing, typography } from "@mediahub/ui-mobile";
import { readSession } from "../../../../../lib/session";
import {
  EquipmentApiError,
  fetchEquipmentList,
  submitBorrowRequest,
} from "../../../../../lib/equipment-api-client";
import type { MockEquipment } from "../../../../../lib/mock-equipment-data";
import { EquipmentPageShell, ErrorBanner } from "../../_shared";

type Step = "photo" | "signature" | "review";
const STEP_ORDER: Step[] = ["photo", "signature", "review"];
const STEP_LABEL: Record<Step, string> = {
  photo: "拍照记录设备状态",
  signature: "签字确认领用",
  review: "核对并提交",
};

/**
 * 高价值设备申请（拍照+签字流程）—— 与低价值"一键借还"刻意采用完全不同的
 * 页面外壳（独立路由页面而非同页弹层、琥珀色主题而非绿色、顶部步骤指示器）：
 * frontend-logic-design 诊断结论——这是两条深度不同的交互路径（L3 执行 vs L0
 * 内一键操作），必须用不同容器表达深度差异，不能只靠一个徽标区分，否则用户
 * 点错后要退出的成本很高（高价值设备误走一键借还在后端会被 VALIDATION_FAILED
 * 拦截，但更好的设计是从入口就让用户几乎不可能点错——TierBadge + 完全不同的
 * 页面质感双重保险）。
 */
export default function HighValueApplyPage(): ReactElement {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const equipmentId = params.id;

  const [equipment, setEquipment] = useState<MockEquipment | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("photo");
  const [photoTaken, setPhotoTaken] = useState(false);
  const [signed, setSigned] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    const session = readSession();
    if (!session) {
      router.replace("/login");
      return;
    }
    fetchEquipmentList()
      .then((list) => {
        const found = list.find((e) => e.id === equipmentId);
        if (!found) {
          setLoadError("没找到这条设备记录，可能已经被删掉了");
          return;
        }
        setEquipment(found);
      })
      .catch((err) => {
        setLoadError(err instanceof EquipmentApiError ? err.message : "设备信息加载失败，请稍后再试");
      });
  }, [equipmentId, router]);

  if (loadError) {
    return (
      <EquipmentPageShell title="高价值设备申请" tint={colors.warningSurfaceTint}>
        <ErrorBanner>{loadError}</ErrorBanner>
      </EquipmentPageShell>
    );
  }

  if (!equipment) {
    return (
      <EquipmentPageShell title="高价值设备申请" tint={colors.warningSurfaceTint}>
        <p style={{ color: colors.muted, fontSize: typography.size.sm }}>加载中…</p>
      </EquipmentPageShell>
    );
  }

  // 本周日之前（演示数据 br-001 冲突窗口）算作"目标时段已被占用"，触发 PRD §7 边界场景；
  // 演示用固定申请窗口：本周六 09:00-18:00，恰好落在 mock 数据 br-001 的冲突区间内。
  const requestedStartAt = "2026-07-11T01:00:00.000Z";
  const requestedEndAt = "2026-07-11T10:00:00.000Z";

  const handleSubmit = async (): Promise<void> => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      await submitBorrowRequest({
        equipmentId: equipment.id,
        requestedStartAt,
        requestedEndAt,
        conditionPhotoAttachment: "https://mock-cdn.local/borrow/demo-condition.jpg",
        signatureAttachment: "https://mock-cdn.local/borrow/demo-signature.png",
      });
      router.push("/equipment/borrow-records");
    } catch (err) {
      setSubmitError(
        err instanceof EquipmentApiError ? err.message : "提交失败，请稍后再试",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <EquipmentPageShell title="高价值设备申请" tint={colors.warningSurfaceTint}>
      <Card style={{ borderLeft: `4px solid ${colors.warning}` }}>
        <div style={{ display: "flex", flexDirection: "column", gap: spacing.xs }}>
          <span
            style={{
              fontSize: typography.size.xs,
              fontWeight: typography.weight.semibold,
              color: colors.warning,
            }}
          >
            高价值设备 · 需拍照签字
          </span>
          <span style={{ fontSize: typography.size.lg, fontWeight: typography.weight.semibold, color: colors.foreground }}>
            {equipment.name}
          </span>
          <span style={{ fontSize: typography.size.xs, color: colors.muted }}>{equipment.assetNo}</span>
        </div>
      </Card>

      <StepIndicator current={step} />

      {step === "photo" ? (
        <StepCard
          title={STEP_LABEL.photo}
          description="拍摄设备当前外观与配件状态，用于领用时留证。"
        >
          <BigButton
            variant={photoTaken ? "secondary" : "primary"}
            onClick={() => setPhotoTaken(true)}
          >
            {photoTaken ? "已拍照 ✓ 重新拍摄" : "拍照记录设备状态"}
          </BigButton>
          <BigButton
            variant="secondary"
            disabled={!photoTaken}
            onClick={() => setStep("signature")}
          >
            下一步：签字
          </BigButton>
        </StepCard>
      ) : null}

      {step === "signature" ? (
        <StepCard title={STEP_LABEL.signature} description="签字确认本次领用与保管责任。">
          <BigButton variant={signed ? "secondary" : "primary"} onClick={() => setSigned(true)}>
            {signed ? "已签字 ✓ 重新签字" : "点击签字"}
          </BigButton>
          <BigButton variant="secondary" disabled={!signed} onClick={() => setStep("review")}>
            下一步：核对提交
          </BigButton>
        </StepCard>
      ) : null}

      {step === "review" ? (
        <StepCard title={STEP_LABEL.review} description="确认信息无误后提交，将进入器材管理员审批。">
          <div style={{ display: "flex", flexDirection: "column", gap: spacing.xs }}>
            <ReviewRow label="设备" value={equipment.name} />
            <ReviewRow label="领用状态照片" value={photoTaken ? "已拍摄" : "未拍摄"} />
            <ReviewRow label="签字确认" value={signed ? "已签字" : "未签字"} />
          </div>

          {submitError ? (
            <p role="alert" style={{ margin: 0, color: colors.danger, fontSize: typography.size.sm }}>
              {submitError}
            </p>
          ) : null}

          <BigButton onClick={handleSubmit} loading={submitting} disabled={!photoTaken || !signed}>
            提交申请
          </BigButton>
        </StepCard>
      ) : null}
    </EquipmentPageShell>
  );
}

function StepIndicator({ current }: { current: Step }): ReactElement {
  const currentIndex = STEP_ORDER.indexOf(current);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: spacing.xs }} aria-label="申请步骤进度">
      {STEP_ORDER.map((step, index) => {
        const done = index < currentIndex;
        const active = index === currentIndex;
        const highlighted = done || active;
        return (
          <div key={step} style={{ display: "flex", alignItems: "center", flex: 1, gap: spacing.xs }}>
            <div
              style={{
                width: 24,
                height: 24,
                borderRadius: "50%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: typography.size.xs,
                fontWeight: typography.weight.semibold,
                backgroundColor: highlighted ? colors.warning : colors.mutedSurface,
                color: highlighted ? colors.onPrimary : colors.muted,
                flexShrink: 0,
              }}
            >
              {done ? "✓" : index + 1}
            </div>
            {index < STEP_ORDER.length - 1 ? (
              <div
                style={{
                  flex: 1,
                  height: 2,
                  backgroundColor: done ? colors.warning : colors.border,
                }}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function StepCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}): ReactElement {
  return (
    <Card>
      <div style={{ display: "flex", flexDirection: "column", gap: spacing.md }}>
        <div style={{ display: "flex", flexDirection: "column", gap: spacing.xs }}>
          <h2 style={{ margin: 0, fontSize: typography.size.md, color: colors.foreground }}>{title}</h2>
          <p style={{ margin: 0, fontSize: typography.size.sm, color: colors.muted }}>{description}</p>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: spacing.sm }}>{children}</div>
      </div>
    </Card>
  );
}

function ReviewRow({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: spacing.sm }}>
      <span style={{ fontSize: typography.size.sm, color: colors.muted }}>{label}</span>
      <span style={{ fontSize: typography.size.sm, color: colors.foreground, fontWeight: typography.weight.medium }}>
        {value}
      </span>
    </div>
  );
}
