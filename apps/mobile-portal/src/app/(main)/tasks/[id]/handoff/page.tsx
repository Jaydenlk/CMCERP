"use client";

import { useCallback, useEffect, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { useParams, useRouter } from "next/navigation";
import { BigButton, Card, colors, radius, spacing, typography } from "@mediahub/ui-mobile";
import { readSession } from "../../../../../lib/session";
import { TaskApiError, fetchTaskDetail } from "../../../../../lib/task-api-client";
import {
  HandoffApiError,
  acknowledgeHandoffPacket,
  fetchHandoffCandidates,
  fetchHandoffPackets,
  initiateHandoff,
} from "../../../../../lib/handoff-api-client";
import { PROGRESS_STAGE_LABEL } from "../../../../../lib/mock-task-data";
import type {
  MockHandoffPacket,
  MockMemberOption,
  MockTask,
} from "../../../../../lib/mock-task-data";

/**
 * 任务接力交接页 —— T17。复用 T15 已建的 Card/BigButton 视觉语言与 PageShell/Banner 布局约定，
 * 不重新实现任务详情组件，仅新增交接专属三态：
 *   ①当前持有人 → 发起交接表单；②接手人 → 交接包卡片 + 确认收到；③非相关方 → 只读提示，不假装可操作。
 * frontend-logic-design 诊断：交接包五要素顺序 = 进度/阶段(先定位"在哪") → 素材位置(唯一可操作资源，
 * 提到"已完成"之前因为接手人第一件事是点开素材) → 已完成(背景) → 待办(最需要执行的清单) →
 * 坑点(最后但用 Banner 警示态强调，读完即刻要开工，记忆最新鲜)。
 */
export default function TaskHandoffPage(): ReactElement {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const taskId = params.id;

  const [task, setTask] = useState<MockTask | null>(null);
  const [packets, setPackets] = useState<MockHandoffPacket[] | null>(null);
  const [currentMemberId, setCurrentMemberId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([fetchTaskDetail(taskId), fetchHandoffPackets(taskId)])
      .then(([t, p]) => {
        setTask(t);
        setPackets(p);
        setLoadError(null);
      })
      .catch((err) => {
        setLoadError(
          err instanceof TaskApiError || err instanceof HandoffApiError
            ? err.message
            : "交接信息加载失败，请稍后再试",
        );
      });
  }, [taskId]);

  useEffect(() => {
    const session = readSession();
    if (!session) {
      router.replace("/login");
      return;
    }
    setCurrentMemberId(session.member.id);
    load();
  }, [router, load]);

  if (loadError) {
    return (
      <PageShell>
        <Banner tone="danger">{loadError}</Banner>
        <BigButton variant="secondary" onClick={() => router.push(`/tasks/${taskId}`)}>
          返回任务详情
        </BigButton>
      </PageShell>
    );
  }

  if (!task || !packets || !currentMemberId) {
    return (
      <PageShell>
        <p style={{ color: colors.muted, fontSize: typography.size.sm }}>加载中…</p>
      </PageShell>
    );
  }

  const latestPacket = packets.length > 0 ? packets[packets.length - 1] : null;
  const isCurrentHolder = task.currentHolderMemberId === currentMemberId;
  // 修复 AUDIT-T17.md #1（blocking）：原判定仅看"这份包是不是发给我的"，未排除"我已确认收到"
  // 的情形——对接力链上除首任持有人外的任何后续持有人恒真（持有人流转必然伴随一次以其为
  // toMemberId 的交接包），导致 isCurrentHolder 分支永不可达，整条链最多只能交接一次。
  // 叠加"未确认"条件：只有"待我确认的未读交接包"才应停在只读确认视图；一旦确认过，
  // 即视为已消费该状态，作为新持有人应能看到发起交接表单，走通多跳接力（PRD §4.3）。
  const isPendingRecipientOfLatest =
    latestPacket?.toMemberId === currentMemberId && !latestPacket.acknowledgedAt;

  // 视角判定（三态互斥，MECE）：
  // ①我是接手人且这份发给我的最新交接包**尚未确认** → 展示交接包 + 确认收到；
  // ②我是当前持有人（且不是①的情况，即没有待自己确认的未确认交接包——包括从未收到过、
  //   或已确认过转为新持有人两种情形）→ 展示发起交接表单，可再次接力给下一棒；
  // ③两者都不是 → 只读提示，不提供可操作表单（真正的拦截在提交时由后端兜底，此处只是体验层不假装可操作）。
  return (
    <PageShell>
      <TaskSummaryCard task={task} />
      {isPendingRecipientOfLatest ? (
        <ReceivedPacketView packet={latestPacket!} task={task} onAcknowledged={load} />
      ) : isCurrentHolder ? (
        <InitiateHandoffForm task={task} onSubmitted={load} />
      ) : (
        <Card>
          <Banner tone="warning">这个任务现在不是你在跟进，没法发起交接</Banner>
        </Card>
      )}
      <BigButton variant="secondary" onClick={() => router.push(`/tasks/${taskId}`)}>
        返回任务详情
      </BigButton>
    </PageShell>
  );
}

// ---------------------------------------------------------------------------
// 任务摘要（复用 T15 任务详情信息，压缩为一句话，避免与任务详情页重复展示大段信息）
// ---------------------------------------------------------------------------

function TaskSummaryCard({ task }: { task: MockTask }): ReactElement {
  return (
    <Card>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: spacing.sm }}>
        <h1
          style={{
            margin: 0,
            fontSize: typography.size.lg,
            fontWeight: typography.weight.bold,
            fontFamily: typography.fontFamilyDisplay,
            color: colors.foreground,
          }}
        >
          {task.title}
        </h1>
      </div>
      <p style={{ margin: `${spacing.xs}px 0 0`, color: colors.muted, fontSize: typography.size.xs }}>
        {task.taskNo} · 当前阶段：{PROGRESS_STAGE_LABEL[task.progressStage].title}
      </p>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 发起交接表单（正常流程①②③：选接手人 → 填素材链接等 → 提交）
// ---------------------------------------------------------------------------

function InitiateHandoffForm({
  task,
  onSubmitted,
}: {
  task: MockTask;
  onSubmitted: () => void;
}): ReactElement {
  const [candidates, setCandidates] = useState<MockMemberOption[] | null>(null);
  const [candidatesError, setCandidatesError] = useState<string | null>(null);
  const [toMemberId, setToMemberId] = useState<string>("");
  const [materialLocationUrl, setMaterialLocationUrl] = useState("");
  const [showMore, setShowMore] = useState(false);
  const [progressSummary, setProgressSummary] = useState("");
  const [completedSummary, setCompletedSummary] = useState("");
  const [remainingSummary, setRemainingSummary] = useState("");
  const [notesAndPitfalls, setNotesAndPitfalls] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    fetchHandoffCandidates()
      .then((list) => {
        setCandidates(list);
        setCandidatesError(null);
      })
      .catch((err) => {
        setCandidatesError(
          err instanceof HandoffApiError ? err.message : "接手人名录加载失败，请稍后再试",
        );
      });
  }, []);

  const canSubmit = toMemberId.length > 0 && materialLocationUrl.trim().length > 0 && !submitting;

  async function handleSubmit(): Promise<void> {
    if (!canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await initiateHandoff(task.id, {
        toMemberId,
        materialLocationUrl: materialLocationUrl.trim(),
        progressSummary: progressSummary.trim() || undefined,
        completedSummary: completedSummary.trim() || undefined,
        remainingSummary: remainingSummary.trim() || undefined,
        notesAndPitfalls: notesAndPitfalls.trim() || undefined,
      });
      onSubmitted();
    } catch (err) {
      setSubmitError(
        err instanceof HandoffApiError ? err.message : "提交失败了，请稍后再试",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card>
      <p style={{ margin: `0 0 ${spacing.md}px`, fontSize: typography.size.md, fontWeight: typography.weight.semibold, color: colors.foreground }}>
        交给谁接着做？
      </p>

      <Field label="接手人" required>
        {candidatesError ? (
          <Banner tone="danger">{candidatesError}</Banner>
        ) : !candidates ? (
          <p style={{ margin: 0, color: colors.muted, fontSize: typography.size.sm }}>加载中…</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: spacing.sm }}>
            {candidates.map((member) => (
              <RecipientOption
                key={member.id}
                member={member}
                selected={toMemberId === member.id}
                onSelect={() => setToMemberId(member.id)}
              />
            ))}
          </div>
        )}
      </Field>

      <div style={{ marginTop: spacing.md }}>
        <Field label="素材位置（网盘/飞书云盘链接）" required>
          <input
            type="url"
            inputMode="url"
            value={materialLocationUrl}
            onChange={(event) => setMaterialLocationUrl(event.target.value)}
            placeholder="粘贴素材网盘链接（必填）"
            style={inputStyle}
          />
        </Field>
      </div>

      <div style={{ marginTop: spacing.md }}>
        <button
          type="button"
          onClick={() => setShowMore((v) => !v)}
          style={disclosureButtonStyle}
        >
          {showMore ? "收起补充信息 ▲" : "补充信息（选填，不填由系统自动带上当前记录） ▼"}
        </button>
      </div>

      {showMore ? (
        <div style={{ display: "flex", flexDirection: "column", gap: spacing.md, marginTop: spacing.md }}>
          <Field label="进度说明">
            <textarea
              value={progressSummary}
              onChange={(event) => setProgressSummary(event.target.value)}
              placeholder="当前进度与所处阶段说明（不填自动带上当前任务阶段）"
              rows={2}
              style={textareaStyle}
            />
          </Field>
          <Field label="已完成了什么">
            <textarea
              value={completedSummary}
              onChange={(event) => setCompletedSummary(event.target.value)}
              placeholder="已完成的工作（不填自动带上进度记录）"
              rows={2}
              style={textareaStyle}
            />
          </Field>
          <Field label="还剩什么（待办）">
            <textarea
              value={remainingSummary}
              onChange={(event) => setRemainingSummary(event.target.value)}
              placeholder="还需要做什么"
              rows={2}
              style={textareaStyle}
            />
          </Field>
          <Field label="注意点 / 坑点">
            <textarea
              value={notesAndPitfalls}
              onChange={(event) => setNotesAndPitfalls(event.target.value)}
              placeholder="接手人需要提前知道的坑点（选填）"
              rows={2}
              style={textareaStyle}
            />
          </Field>
        </div>
      ) : null}

      <div style={{ marginTop: spacing.lg }}>
        <BigButton onClick={handleSubmit} loading={submitting} disabled={!canSubmit}>
          提交交接
        </BigButton>
      </div>

      {submitError ? (
        <div style={{ marginTop: spacing.md }}>
          <Banner tone="danger">{submitError}</Banner>
        </div>
      ) : null}
    </Card>
  );
}

function RecipientOption({
  member,
  selected,
  onSelect,
}: {
  member: MockMemberOption;
  selected: boolean;
  onSelect: () => void;
}): ReactElement {
  const style: CSSProperties = {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 44,
    padding: `${spacing.sm}px ${spacing.md}px`,
    borderRadius: radius.md,
    border: `1.5px solid ${selected ? colors.primary : colors.border}`,
    backgroundColor: selected ? colors.primarySurface : colors.surface,
    cursor: "pointer",
    touchAction: "manipulation",
    width: "100%",
    textAlign: "left",
  };
  return (
    <button type="button" style={style} onClick={onSelect} aria-pressed={selected}>
      <span style={{ fontSize: typography.size.md, color: colors.foreground, fontWeight: selected ? typography.weight.semibold : typography.weight.regular }}>
        {member.name}
      </span>
      {selected ? <CheckGlyph /> : null}
    </button>
  );
}

// ---------------------------------------------------------------------------
// 接手人视角：交接包展示 + 确认收到（正常流程④⑤）
// 五要素展示顺序：进度/阶段 → 素材位置(可操作) → 已完成 → 待办 → 坑点(警示态，收尾强调)。
// ---------------------------------------------------------------------------

function ReceivedPacketView({
  packet,
  task,
  onAcknowledged,
}: {
  packet: MockHandoffPacket;
  task: MockTask;
  onAcknowledged: () => void;
}): ReactElement {
  const [acking, setAcking] = useState(false);
  const [ackError, setAckError] = useState<string | null>(null);
  const acknowledged = Boolean(packet.acknowledgedAt);

  async function handleAcknowledge(): Promise<void> {
    setAcking(true);
    setAckError(null);
    try {
      await acknowledgeHandoffPacket(packet.id);
      onAcknowledged();
    } catch (err) {
      setAckError(err instanceof HandoffApiError ? err.message : "确认失败了，请稍后再试");
    } finally {
      setAcking(false);
    }
  }

  return (
    <Card>
      <p style={{ margin: `0 0 ${spacing.md}px`, fontSize: typography.size.md, fontWeight: typography.weight.semibold, color: colors.foreground }}>
        收到一份交接包
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: spacing.md }}>
        <PacketField label="进度 / 所处阶段" value={PROGRESS_STAGE_LABEL[packet.handoffStage]?.title ?? packet.handoffStage} />
        <PacketField label="进度说明" value={packet.progressSummary} />

        <div>
          <span style={{ display: "block", fontSize: typography.size.xs, color: colors.muted }}>素材位置</span>
          <a
            href={packet.materialLocationUrl}
            target="_blank"
            rel="noreferrer"
            style={{
              display: "inline-block",
              marginTop: spacing.xs,
              fontSize: typography.size.md,
              color: colors.primary,
              fontWeight: typography.weight.medium,
              wordBreak: "break-all",
            }}
          >
            {packet.materialLocationUrl}
          </a>
        </div>

        <PacketField label="已完成了什么" value={packet.completedSummary} />
        <PacketField label="还剩什么（待办）" value={packet.remainingSummary} />

        {packet.notesAndPitfalls ? (
          <div>
            <span style={{ display: "block", fontSize: typography.size.xs, color: colors.muted, marginBottom: spacing.xs }}>
              注意点 / 坑点
            </span>
            <Banner tone="warning">{packet.notesAndPitfalls}</Banner>
          </div>
        ) : null}
      </div>

      <div style={{ marginTop: spacing.lg }}>
        {acknowledged ? (
          <BigButton variant="secondary" disabled>
            已确认收到 · {formatAckTime(packet.acknowledgedAt!)}
          </BigButton>
        ) : (
          <BigButton onClick={handleAcknowledge} loading={acking}>
            确认收到
          </BigButton>
        )}
      </div>

      {ackError ? (
        <div style={{ marginTop: spacing.md }}>
          <Banner tone="danger">{ackError}</Banner>
        </div>
      ) : null}

      <p style={{ margin: `${spacing.md}px 0 0`, fontSize: typography.size.xs, color: colors.muted }}>
        由 {task.taskNo} 交接而来 · 推送于 {formatAckTime(packet.pushedAt)}
      </p>
    </Card>
  );
}

function PacketField({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div>
      <span style={{ display: "block", fontSize: typography.size.xs, color: colors.muted }}>{label}</span>
      <span style={{ display: "block", fontSize: typography.size.md, color: colors.foreground, marginTop: 2, whiteSpace: "pre-wrap" }}>
        {value}
      </span>
    </div>
  );
}

function formatAckTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// 通用元素
// ---------------------------------------------------------------------------

function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}): ReactElement {
  return (
    <label style={{ display: "block" }}>
      <span
        style={{
          display: "block",
          fontSize: typography.size.sm,
          fontWeight: typography.weight.medium,
          color: colors.foreground,
          marginBottom: spacing.xs,
        }}
      >
        {label} {required ? <span style={{ color: colors.danger }}>*</span> : null}
      </span>
      {children}
    </label>
  );
}

function CheckGlyph(): ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={colors.primary} strokeWidth={2.5} aria-hidden="true">
      <path d="M5 12l5 5L19 7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PageShell({ children }: { children: React.ReactNode }): ReactElement {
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
      {children}
    </main>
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
      }}
    >
      {children}
    </div>
  );
}

const inputStyle: CSSProperties = {
  width: "100%",
  minHeight: 44,
  borderRadius: radius.sm,
  border: `1.5px solid ${colors.border}`,
  padding: `0 ${spacing.md}px`,
  fontSize: typography.size.md,
  fontFamily: typography.fontFamily,
  color: colors.foreground,
  backgroundColor: colors.surface,
};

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

const disclosureButtonStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: "100%",
  minHeight: 40,
  border: "none",
  background: "none",
  color: colors.primary,
  fontSize: typography.size.sm,
  fontWeight: typography.weight.medium,
  cursor: "pointer",
  touchAction: "manipulation",
};
