"use client";

// 我的课表 —— D1-TIMETABLE 交付物（docs\12 §7.2"mobile-portal 增加'我的课表'
// 页面（拍照上传课表截图入口 + 确认/标记有误交互）"）。真实端点核对
// （`apps/api/openapi.json` + `timetable.controller.ts`/`timetable.service.ts`
// 直接核实，4 个端点全部真实存在）：
//   `POST /org/timetable/submissions`                     权限 SELF|DH+|+PL
//   `PATCH /org/timetable/submissions/:id/confirm`         权限 SELF（独占）
//   `PATCH /org/timetable/submissions/:id/flag-incorrect`  权限 SELF（独占）
//   `GET  /org/timetable/slots`                            权限 SELF|DH+|+PL
// 本页接全部 4 个（其中确认/标记有误是 `SELF` 独占端点，天然只能由成员本人
// 在这里操作——admin-console「课表管理」页因此不渲染这两个入口，两页分工
// 互补，见该页头部注释）。
//
// 设计判断（"干事不自填"原则，《数据模型》§3.2.1 判据段："`flagged_incorrect`
// 不允许由课表本人直接改写数据，只能由 `dept_head_fill`/`admin_fill` 渠道产生
// 新提交记录，与'干事不自填'原则一致（PRD §4.1）"）：本页不提供"手动逐条录入
// 时段"的表单——成员本人的角色是①拍照上传课表截图留存 + ②确认/标记有误，
// 逐条录入时段是部长/项目组长/管理员的"代填"职责（admin-console 页面承载）。
// 这不是能力缺失，是与后端已确认的设计原则对齐。
//
// 【诚实标注：OCR 未接入】`noop-timetable-ocr-parser.ts` 占位实现恒返回"尚未
// 接入"；更关键的是真实 `createSubmission()` 服务方法本身从不调用任何 OCR
// 解析器——上传的图片不会被自动识别成时段，本页固定展示这条提示，不因为
// "看起来该有识别结果"就假装能读图。
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { useRouter } from "next/navigation";
import { BigButton, Card, colors, radius, spacing, typography } from "@mediahub/ui-mobile";
import { readSession } from "../../../lib/session";
import {
  RealTimetableApiError,
  confirmTimetableSubmission,
  createTimetableSubmission,
  currentMemberId,
  fetchMyTimetableSlots,
  flagTimetableSubmissionIncorrect,
  uploadTimetablePhoto,
} from "../../../lib/real-timetable-api-client";
import {
  BUSY_TYPE_LABEL,
  WEEKDAY_LABEL,
  WEEKDAY_ORDER,
  formatHourRange,
  type TimetableSlotView,
} from "../../../lib/timetable-types";

interface SubmissionGroup {
  submissionId: string;
  unconfirmed: boolean;
  slots: TimetableSlotView[];
}

function groupBySubmission(slots: TimetableSlotView[]): SubmissionGroup[] {
  const map = new Map<string, SubmissionGroup>();
  for (const slot of slots) {
    let group = map.get(slot.submissionId);
    if (!group) {
      group = { submissionId: slot.submissionId, unconfirmed: slot.unconfirmed, slots: [] };
      map.set(slot.submissionId, group);
    }
    group.slots.push(slot);
  }
  const order = new Map(WEEKDAY_ORDER.map((d, i) => [d, i]));
  for (const group of map.values()) {
    group.slots.sort((a, b) => {
      const dayDiff = (order.get(a.weekday) ?? 0) - (order.get(b.weekday) ?? 0);
      return dayDiff !== 0 ? dayDiff : a.startHour - b.startHour;
    });
  }
  return Array.from(map.values());
}

export default function MyTimetablePage(): ReactElement {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [ready, setReady] = useState(false);
  const [memberId, setMemberId] = useState<string | null>(null);

  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [justSubmittedId, setJustSubmittedId] = useState<string | null>(null);

  const [slots, setSlots] = useState<TimetableSlotView[] | null>(null);
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(true);

  const [busySubmissionId, setBusySubmissionId] = useState<string | null>(null);
  const [flaggingId, setFlaggingId] = useState<string | null>(null);
  const [correctionNote, setCorrectionNote] = useState("");
  const [actionMessage, setActionMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const loadSlots = useCallback(async () => {
    setSlotsLoading(true);
    setSlotsError(null);
    try {
      const body = await fetchMyTimetableSlots({});
      setSlots(body.data ?? []);
    } catch (err) {
      setSlotsError(err instanceof RealTimetableApiError ? err.message : "课表加载失败，请稍后再试");
    } finally {
      setSlotsLoading(false);
    }
  }, []);

  useEffect(() => {
    const session = readSession();
    if (!session) {
      router.replace("/login");
      return;
    }
    setMemberId(currentMemberId());
    setReady(true);
    void loadSlots();
  }, [router, loadSlots]);

  function handlePickPhoto(event: React.ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0] ?? null;
    setUploadError(null);
    setJustSubmittedId(null);
    setPhotoFile(file);
    if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
    setPhotoPreviewUrl(file ? URL.createObjectURL(file) : null);
  }

  async function handleSubmitPhoto(): Promise<void> {
    if (!photoFile || !memberId) return;
    setUploading(true);
    setUploadError(null);
    try {
      const uploaded = await uploadTimetablePhoto(photoFile);
      const result = await createTimetableSubmission({
        memberId,
        submitChannel: "bot_ocr",
        rawImageAttachment: [uploaded.fileId],
      });
      setJustSubmittedId(result.submission.id);
      setPhotoFile(null);
      if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
      setPhotoPreviewUrl(null);
      void loadSlots();
    } catch (err) {
      setUploadError(err instanceof RealTimetableApiError ? err.message : "提交失败，请稍后再试");
    } finally {
      setUploading(false);
    }
  }

  async function handleConfirm(submissionId: string): Promise<void> {
    setBusySubmissionId(submissionId);
    setActionMessage(null);
    try {
      await confirmTimetableSubmission(submissionId);
      setActionMessage({ tone: "success", text: "已确认无误" });
      setJustSubmittedId((cur) => (cur === submissionId ? null : cur));
      void loadSlots();
    } catch (err) {
      setActionMessage({
        tone: "error",
        text: err instanceof RealTimetableApiError ? err.message : "确认失败，请稍后再试",
      });
    } finally {
      setBusySubmissionId(null);
    }
  }

  async function handleFlagConfirm(submissionId: string): Promise<void> {
    setBusySubmissionId(submissionId);
    setActionMessage(null);
    try {
      await flagTimetableSubmissionIncorrect(submissionId, correctionNote.trim() || undefined);
      setActionMessage({ tone: "success", text: "已标记有误，等部长/管理员重新代填" });
      setFlaggingId(null);
      setCorrectionNote("");
      setJustSubmittedId((cur) => (cur === submissionId ? null : cur));
      void loadSlots();
    } catch (err) {
      setActionMessage({
        tone: "error",
        text: err instanceof RealTimetableApiError ? err.message : "标记失败，请稍后再试",
      });
    } finally {
      setBusySubmissionId(null);
    }
  }

  if (!ready) {
    return (
      <main style={{ padding: spacing.xl, fontFamily: typography.fontFamily }}>
        <p style={{ color: colors.muted }}>加载中…</p>
      </main>
    );
  }

  const groups = groupBySubmission(slots ?? []);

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
      }}
    >
      <div>
        <h1
          style={{
            margin: 0,
            fontSize: typography.size.xl,
            fontWeight: typography.weight.bold,
            fontFamily: typography.fontFamilyDisplay,
            color: colors.foreground,
          }}
        >
          我的课表
        </h1>
        <p style={{ margin: "4px 0 0", fontSize: typography.size.sm, color: colors.muted }}>
          上传课表截图留存 · 确认或标记部长/管理员代填的课表
        </p>
      </div>

      <Banner tone="warning">
        系统暂未接入课表图片自动识别——上传的截图<strong>不会</strong>被自动读成时段，仅作留存供部长/
        管理员之后人工核对逐条录入。上传后请尽快联系部长完成正式时段录入。
      </Banner>

      {/* 拍照上传 */}
      <Card>
        <SectionTitle>拍照上传课表截图</SectionTitle>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handlePickPhoto}
          style={{ display: "none" }}
        />
        {photoPreviewUrl ? (
          <img
            src={photoPreviewUrl}
            alt="课表截图预览"
            style={{ width: "100%", borderRadius: radius.md, marginBottom: spacing.md, maxHeight: 260, objectFit: "cover" }}
          />
        ) : null}
        <div style={{ display: "flex", flexDirection: "column", gap: spacing.sm }}>
          <BigButton
            variant={photoFile ? "secondary" : "primary"}
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
          >
            {photoFile ? "重新选择截图" : "拍照 / 选择课表截图"}
          </BigButton>
          {photoFile ? (
            <BigButton onClick={handleSubmitPhoto} loading={uploading} disabled={uploading}>
              提交这张截图
            </BigButton>
          ) : null}
        </div>
        {uploadError ? (
          <div style={{ marginTop: spacing.sm }}>
            <Banner tone="danger">{uploadError}</Banner>
          </div>
        ) : null}
        {justSubmittedId ? (
          <div style={{ marginTop: spacing.md }}>
            <Banner tone="info">
              已提交（记录号 {justSubmittedId.slice(0, 8)}…），状态：待确认。确认无准确时段前请勿点击下方"确认无误"——
              截图本身不会自动生成时段，需等部长/管理员看图代填后，你在这条记录上核实。
            </Banner>
            <div style={{ display: "flex", gap: spacing.md, marginTop: spacing.sm }}>
              <div style={{ flex: 1 }}>
                <BigButton
                  variant="secondary"
                  onClick={() => void handleConfirm(justSubmittedId)}
                  loading={busySubmissionId === justSubmittedId}
                  disabled={busySubmissionId !== null}
                >
                  确认无误
                </BigButton>
              </div>
              <div style={{ flex: 1 }}>
                <BigButton
                  variant="secondary"
                  onClick={() => setFlaggingId(justSubmittedId)}
                  disabled={busySubmissionId !== null}
                >
                  标记有误
                </BigButton>
              </div>
            </div>
          </div>
        ) : null}
      </Card>

      {actionMessage ? <Banner tone={actionMessage.tone === "success" ? "info" : "danger"}>{actionMessage.text}</Banner> : null}

      {/* 已提交的时段 */}
      <div>
        <SectionTitle>已提交的时段</SectionTitle>
        {slotsLoading ? (
          <p style={{ color: colors.muted, fontSize: typography.size.sm }}>加载中…</p>
        ) : slotsError ? (
          <Banner tone="danger">{slotsError}</Banner>
        ) : groups.length === 0 ? (
          <Card padding="compact">
            <p style={{ margin: 0, color: colors.muted, fontSize: typography.size.sm }}>
              还没有任何课表记录，上传一张课表截图开始吧
            </p>
          </Card>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: spacing.md }}>
            {groups.map((group) => (
              <SubmissionCard
                key={group.submissionId}
                group={group}
                busy={busySubmissionId === group.submissionId}
                anyBusy={busySubmissionId !== null}
                flagging={flaggingId === group.submissionId}
                correctionNote={correctionNote}
                onCorrectionNoteChange={setCorrectionNote}
                onConfirm={() => void handleConfirm(group.submissionId)}
                onStartFlag={() => {
                  setFlaggingId(group.submissionId);
                  setCorrectionNote("");
                }}
                onCancelFlag={() => {
                  setFlaggingId(null);
                  setCorrectionNote("");
                }}
                onSubmitFlag={() => void handleFlagConfirm(group.submissionId)}
              />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }): ReactElement {
  return (
    <h2
      style={{
        margin: `0 0 ${spacing.sm}px`,
        fontSize: typography.size.md,
        fontWeight: typography.weight.semibold,
        color: colors.foreground,
      }}
    >
      {children}
    </h2>
  );
}

function SubmissionCard({
  group,
  busy,
  anyBusy,
  flagging,
  correctionNote,
  onCorrectionNoteChange,
  onConfirm,
  onStartFlag,
  onCancelFlag,
  onSubmitFlag,
}: {
  group: SubmissionGroup;
  busy: boolean;
  anyBusy: boolean;
  flagging: boolean;
  correctionNote: string;
  onCorrectionNoteChange: (v: string) => void;
  onConfirm: () => void;
  onStartFlag: () => void;
  onCancelFlag: () => void;
  onSubmitFlag: () => void;
}): ReactElement {
  return (
    <Card>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: spacing.sm }}>
        <span style={{ fontSize: typography.size.xs, color: colors.muted, fontFamily: typography.fontFamilyMono }}>
          记录 {group.submissionId.slice(0, 8)}…
        </span>
        {group.unconfirmed ? <StatusPill tone="warning">需人工核实</StatusPill> : <StatusPill tone="success">已确认</StatusPill>}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: spacing.xs }}>
        {group.slots.map((slot) => (
          <div
            key={slot.id}
            style={{
              display: "flex",
              justifyContent: "space-between",
              gap: spacing.sm,
              fontSize: typography.size.sm,
              padding: `${spacing.xs}px 0`,
              borderBottom: `1px solid ${colors.border}`,
            }}
          >
            <span style={{ color: colors.foreground, fontWeight: typography.weight.medium }}>
              {WEEKDAY_LABEL[slot.weekday]} {formatHourRange(slot.startHour, slot.endHour)}
            </span>
            <span style={{ color: colors.muted }}>
              {BUSY_TYPE_LABEL[slot.busyType]}
              {slot.label ? ` · ${slot.label}` : ""}
            </span>
          </div>
        ))}
      </div>

      {group.unconfirmed ? (
        flagging ? (
          <div style={{ display: "flex", flexDirection: "column", gap: spacing.sm, marginTop: spacing.md }}>
            <label>
              <span
                style={{
                  display: "block",
                  fontSize: typography.size.sm,
                  fontWeight: typography.weight.medium,
                  marginBottom: spacing.xs,
                }}
              >
                哪里不对？（选填，方便部长核实）
              </span>
              <textarea
                value={correctionNote}
                onChange={(e) => onCorrectionNoteChange(e.target.value)}
                placeholder="例如：周三下午的课记错了"
                rows={3}
                style={textareaStyle}
              />
            </label>
            <div style={{ display: "flex", gap: spacing.sm }}>
              <div style={{ flex: 1 }}>
                <BigButton variant="secondary" onClick={onCancelFlag} disabled={busy}>
                  取消
                </BigButton>
              </div>
              <div style={{ flex: 1 }}>
                <BigButton variant="danger" onClick={onSubmitFlag} loading={busy} disabled={busy}>
                  确认标记有误
                </BigButton>
              </div>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", gap: spacing.sm, marginTop: spacing.md }}>
            <div style={{ flex: 1 }}>
              <BigButton variant="secondary" onClick={onConfirm} loading={busy} disabled={anyBusy}>
                确认无误
              </BigButton>
            </div>
            <div style={{ flex: 1 }}>
              <BigButton variant="secondary" onClick={onStartFlag} disabled={anyBusy}>
                标记有误
              </BigButton>
            </div>
          </div>
        )
      ) : null}
    </Card>
  );
}

function StatusPill({ tone, children }: { tone: "success" | "warning"; children: React.ReactNode }): ReactElement {
  const toneColor = tone === "warning" ? colors.warning : colors.success;
  const toneBg = tone === "warning" ? colors.warningSurface : colors.successSurface;
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: "3px 10px",
        borderRadius: radius.pill,
        backgroundColor: toneBg,
        color: toneColor,
        fontSize: typography.size.xs,
        fontWeight: typography.weight.semibold,
      }}
    >
      {children}
    </span>
  );
}

function Banner({ tone, children }: { tone: "info" | "warning" | "danger"; children: React.ReactNode }): ReactElement {
  const toneColor = tone === "danger" ? colors.danger : tone === "warning" ? colors.warning : colors.primary;
  return (
    <div
      role="status"
      style={{
        backgroundColor: `${toneColor}14`,
        border: `1px solid ${toneColor}55`,
        color: colors.foreground,
        borderRadius: radius.md,
        padding: `${spacing.sm}px ${spacing.md}px`,
        fontSize: typography.size.sm,
        lineHeight: 1.6,
      }}
    >
      {children}
    </div>
  );
}

const textareaStyle: CSSProperties = {
  width: "100%",
  minHeight: 72,
  borderRadius: radius.sm,
  border: `1.5px solid ${colors.border}`,
  padding: spacing.md,
  fontSize: typography.size.md,
  fontFamily: typography.fontFamily,
  color: colors.foreground,
  backgroundColor: colors.surface,
  resize: "vertical",
};
