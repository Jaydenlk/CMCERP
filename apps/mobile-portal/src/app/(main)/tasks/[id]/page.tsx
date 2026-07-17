"use client";

import { useCallback, useEffect, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { useParams, useRouter } from "next/navigation";
import { BigButton, Card, colors, radius, spacing, typography } from "@mediahub/ui-mobile";
import { readSession } from "../../../../lib/session";
import {
  TaskApiError,
  fetchTaskDetail,
  respondToAssignment,
  updateTaskProgress,
} from "../../../../lib/task-api-client";
import {
  PROGRESS_STAGE_LABEL,
  PROGRESS_STAGE_ORDER,
  priorityLabelOf,
} from "../../../../lib/mock-task-data";
import type { MockProgressStage, MockTask } from "../../../../lib/mock-task-data";

const STATUS_LABEL: Record<MockTask["status"], string> = {
  dispatched_pending_accept: "待接收",
  accepted_in_progress: "进行中",
  pending_review: "待审核",
  completed: "已完成",
  rejected: "已拒绝",
  reassigned: "已改派",
  timed_out: "已超时",
};

/**
 * 任务详情页 —— 高频"接单"链路第 3~5 步（点开→接受→变进行中，3 步收口的后两步在本页完成，
 * 全程无二级弹窗/无额外跳转）。大按钮"接受/拒绝"并排展示（PRD 卡要求"大按钮"），
 * 拒绝理由用同页展开态而非跳转新页或 Modal（ui-ux-pro-max 判据：轻量表单优先 inline，
 * 保持上下文，不打断任务详情信息，且不额外增加"点击步数"）。
 */
export default function TaskDetailPage(): ReactElement {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const taskId = params.id;

  const [task, setTask] = useState<MockTask | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [currentMemberId, setCurrentMemberId] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchTaskDetail(taskId)
      .then((t) => {
        setTask(t);
        setLoadError(null);
      })
      .catch((err) => {
        setLoadError(err instanceof TaskApiError ? err.message : "任务详情加载失败，请稍后再试");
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
        <BigButton variant="secondary" onClick={() => router.push("/tasks")}>
          返回任务列表
        </BigButton>
      </PageShell>
    );
  }

  if (!task || !currentMemberId) {
    return (
      <PageShell>
        <p style={{ color: colors.muted, fontSize: typography.size.sm }}>加载中…</p>
      </PageShell>
    );
  }

  return (
    <PageShell>
      <HeaderCard task={task} />
      <InfoCard task={task} />
      {task.status === "dispatched_pending_accept" ? (
        <RespondSection task={task} onDone={load} />
      ) : null}
      {task.status === "accepted_in_progress" || task.status === "pending_review" ? (
        <ProgressSection task={task} currentMemberId={currentMemberId} onDone={load} />
      ) : null}
      {task.currentHolderMemberId === currentMemberId &&
      (task.status === "accepted_in_progress" || task.status === "pending_review") ? (
        <HandoffEntrySection taskId={task.id} />
      ) : null}
      <BigButton variant="secondary" onClick={() => router.push("/tasks")}>
        返回任务列表
      </BigButton>
    </PageShell>
  );
}

// ---------------------------------------------------------------------------
// 展示区块
// ---------------------------------------------------------------------------

function HeaderCard({ task }: { task: MockTask }): ReactElement {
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
        <StatusPill label={STATUS_LABEL[task.status]} />
      </div>
      <p style={{ margin: `${spacing.xs}px 0 0`, color: colors.muted, fontSize: typography.size.xs }}>
        {task.taskNo} · {task.taskTypeLabel} · 优先级：{priorityLabelOf(task.priority)}
      </p>
    </Card>
  );
}

function InfoCard({ task }: { task: MockTask }): ReactElement {
  return (
    <Card>
      <div style={{ display: "flex", flexDirection: "column", gap: spacing.md }}>
        <FieldRow label="拍摄时间" value={task.shootStartAtText} />
        <FieldRow label="拍摄地点" value={task.shootLocation} />
        <FieldRow label="交付要求" value={`${task.deliverableType}${task.deliverableUsage ? `（${task.deliverableUsage}）` : ""}`} />
        <FieldRow label="交付截止" value={task.deliverableDeadlineText} />
        {task.description ? <FieldRow label="任务说明" value={task.description} /> : null}
      </div>
    </Card>
  );
}

function FieldRow({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div>
      <span style={{ display: "block", fontSize: typography.size.xs, color: colors.muted }}>{label}</span>
      <span style={{ display: "block", fontSize: typography.size.md, color: colors.foreground, marginTop: 2 }}>
        {value}
      </span>
    </div>
  );
}

function StatusPill({ label }: { label: string }): ReactElement {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: `4px ${spacing.sm}px`,
        borderRadius: radius.pill,
        backgroundColor: colors.mutedSurface,
        color: colors.primaryDark,
        fontSize: typography.size.xs,
        fontWeight: typography.weight.semibold,
        flexShrink: 0,
      }}
    >
      {label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// 接受 / 拒绝（边界①：拒绝必须填理由，不可空提交）
// ---------------------------------------------------------------------------

function RespondSection({ task, onDone }: { task: MockTask; onDone: () => void }): ReactElement {
  const [mode, setMode] = useState<"idle" | "declining">("idle");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  async function handleAccept(): Promise<void> {
    setSubmitting(true);
    setSubmitError(null);
    try {
      await respondToAssignment(task.assignment.id, "accept");
      onDone();
    } catch (err) {
      setSubmitError(err instanceof TaskApiError ? err.message : "提交失败了，请稍后再试");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDecline(): Promise<void> {
    const trimmed = reason.trim();
    if (trimmed.length === 0) return; // 前端硬拦截：空理由禁用提交按钮，这里是二次兜底
    setSubmitting(true);
    setSubmitError(null);
    try {
      await respondToAssignment(task.assignment.id, "decline", trimmed);
      onDone();
    } catch (err) {
      setSubmitError(err instanceof TaskApiError ? err.message : "提交失败了，请稍后再试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card>
      <p style={{ margin: `0 0 ${spacing.md}px`, fontSize: typography.size.sm, color: colors.muted }}>
        这个任务邀请了你，确认是否接受
      </p>

      {mode === "idle" ? (
        <div style={{ display: "flex", gap: spacing.md }}>
          <div style={{ flex: 1 }}>
            <BigButton onClick={handleAccept} loading={submitting} disabled={submitting}>
              接受
            </BigButton>
          </div>
          <div style={{ flex: 1 }}>
            <BigButton
              variant="danger"
              onClick={() => setMode("declining")}
              disabled={submitting}
            >
              拒绝
            </BigButton>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: spacing.md }}>
          <label>
            <span
              style={{
                display: "block",
                fontSize: typography.size.sm,
                fontWeight: typography.weight.medium,
                marginBottom: spacing.xs,
              }}
            >
              拒绝理由 <span style={{ color: colors.danger }}>*</span>
            </span>
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="说说拒绝的原因，方便部长安排别人（必填）"
              rows={3}
              style={textareaStyle}
              autoFocus
            />
          </label>
          <div style={{ display: "flex", gap: spacing.md }}>
            <div style={{ flex: 1 }}>
              <BigButton
                variant="secondary"
                onClick={() => {
                  setMode("idle");
                  setReason("");
                  setSubmitError(null);
                }}
                disabled={submitting}
              >
                取消
              </BigButton>
            </div>
            <div style={{ flex: 1 }}>
              <BigButton
                variant="danger"
                onClick={handleConfirmDecline}
                loading={submitting}
                disabled={submitting || reason.trim().length === 0}
              >
                确认拒绝
              </BigButton>
            </div>
          </div>
        </div>
      )}

      {submitError ? (
        <div style={{ marginTop: spacing.md }}>
          <Banner tone="danger">{submitError}</Banner>
        </div>
      ) : null}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 报进度（选项卡片非自由文本，呼应 PRD §7"能选就不填"）
// 边界②：非当前持有人尝试报进度 → 后端拦截，前端展示场景化提示，不假装可操作。
// ---------------------------------------------------------------------------

function ProgressSection({
  task,
  currentMemberId,
  onDone,
}: {
  task: MockTask;
  currentMemberId: string;
  onDone: () => void;
}): ReactElement {
  const [submitting, setSubmitting] = useState<MockProgressStage | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pendingJump, setPendingJump] = useState<MockProgressStage | null>(null);

  const isHolder = task.currentHolderMemberId === currentMemberId;

  async function commitStage(stage: MockProgressStage): Promise<void> {
    setSubmitting(stage);
    setSubmitError(null);
    try {
      await updateTaskProgress(task.id, stage, task.progressStage);
      onDone();
    } catch (err) {
      setSubmitError(err instanceof TaskApiError ? err.message : "提交失败了，请稍后再试");
    } finally {
      setSubmitting(null);
      setPendingJump(null);
    }
  }

  function handlePick(stage: MockProgressStage): void {
    if (stage === task.progressStage || submitting) return;
    const currentIndex = PROGRESS_STAGE_ORDER.indexOf(task.progressStage);
    const targetIndex = PROGRESS_STAGE_ORDER.indexOf(stage);
    if (targetIndex > currentIndex + 1) {
      // 跳阶段二次确认（设计诊断：契约允许跳阶段但会记录，前端需提示避免误触）。
      setPendingJump(stage);
      return;
    }
    void commitStage(stage);
  }

  return (
    <Card>
      <p style={{ margin: `0 0 ${spacing.md}px`, fontSize: typography.size.sm, color: colors.muted }}>
        当前进度：{PROGRESS_STAGE_LABEL[task.progressStage].title}
      </p>

      {!isHolder ? (
        <Banner tone="warning">这个任务现在不是你在跟进，没法更新进度</Banner>
      ) : (
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: spacing.sm }}>
            {PROGRESS_STAGE_ORDER.map((stage) => (
              <ProgressStageCard
                key={stage}
                stage={stage}
                isCurrent={stage === task.progressStage}
                isSubmitting={submitting === stage}
                disabled={submitting !== null}
                onPick={() => handlePick(stage)}
              />
            ))}
          </div>

          {pendingJump ? (
            <div style={{ marginTop: spacing.md }}>
              <Banner tone="info">
                直接跳到"{PROGRESS_STAGE_LABEL[pendingJump].title}"？中间阶段会被记录为跳过。
              </Banner>
              <div style={{ display: "flex", gap: spacing.md, marginTop: spacing.sm }}>
                <div style={{ flex: 1 }}>
                  <BigButton variant="secondary" onClick={() => setPendingJump(null)}>
                    取消
                  </BigButton>
                </div>
                <div style={{ flex: 1 }}>
                  <BigButton onClick={() => void commitStage(pendingJump)} loading={submitting === pendingJump}>
                    确认跳阶段
                  </BigButton>
                </div>
              </div>
            </div>
          ) : null}
        </>
      )}

      {submitError ? (
        <div style={{ marginTop: spacing.md }}>
          <Banner tone="danger">{submitError}</Banner>
        </div>
      ) : null}
    </Card>
  );
}

function ProgressStageCard({
  stage,
  isCurrent,
  isSubmitting,
  disabled,
  onPick,
}: {
  stage: MockProgressStage;
  isCurrent: boolean;
  isSubmitting: boolean;
  disabled: boolean;
  onPick: () => void;
}): ReactElement {
  const meta = PROGRESS_STAGE_LABEL[stage];
  const style: CSSProperties = {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    minHeight: 56,
    padding: `${spacing.sm}px ${spacing.md}px`,
    borderRadius: radius.md,
    border: `1.5px solid ${isCurrent ? colors.primary : colors.border}`,
    backgroundColor: isCurrent ? colors.primarySurface : colors.surface,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled && !isSubmitting ? 0.6 : 1,
    touchAction: "manipulation",
    width: "100%",
    textAlign: "left",
  };
  return (
    <button type="button" style={style} onClick={onPick} disabled={disabled} aria-pressed={isCurrent}>
      <span>
        <span
          style={{
            display: "block",
            fontSize: typography.size.md,
            fontWeight: isCurrent ? typography.weight.semibold : typography.weight.medium,
            color: colors.foreground,
          }}
        >
          {meta.title}
        </span>
        <span style={{ display: "block", fontSize: typography.size.xs, color: colors.muted, marginTop: 2 }}>
          {meta.hint}
        </span>
      </span>
      {isCurrent ? <CheckGlyph /> : isSubmitting ? <SpinnerGlyph /> : null}
    </button>
  );
}

function CheckGlyph(): ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={colors.primary} strokeWidth={2.5} aria-hidden="true">
      <path d="M5 12l5 5L19 7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SpinnerGlyph(): ReactElement {
  return (
    <span
      aria-hidden="true"
      style={{
        width: 16,
        height: 16,
        borderRadius: "50%",
        border: `2px solid ${colors.primary}55`,
        borderTopColor: colors.primary,
        display: "inline-block",
        animation: "mediahub-spin 0.7s linear infinite",
      }}
    />
  );
}

// ---------------------------------------------------------------------------
// 接力交接入口（T17 扩展，非重实现）——当前持有人可"交给XX接着做"，跳转到独立交接页
// （apps/mobile-portal/src/app/(main)/tasks/[id]/handoff/page.tsx），
// 复用本页已具备的持有人判定逻辑，不在详情页内嵌交接表单（渐进式披露：交接是独立任务动作，
// 走独立页面而非在任务详情页堆叠更多表单，保持本页信息密度）。
// ---------------------------------------------------------------------------

function HandoffEntrySection({ taskId }: { taskId: string }): ReactElement {
  const router = useRouter();
  return (
    <Card>
      <p style={{ margin: `0 0 ${spacing.md}px`, fontSize: typography.size.sm, color: colors.muted }}>
        要转交给别人接着做吗？
      </p>
      <BigButton variant="secondary" onClick={() => router.push(`/tasks/${taskId}/handoff`)}>
        交给别人接着做
      </BigButton>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 布局与通用元素
// ---------------------------------------------------------------------------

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

const textareaStyle: CSSProperties = {
  width: "100%",
  minHeight: 88,
  borderRadius: radius.sm,
  border: `1.5px solid ${colors.border}`,
  padding: spacing.md,
  fontSize: typography.size.md,
  fontFamily: typography.fontFamily,
  color: colors.foreground,
  backgroundColor: colors.surface,
  resize: "vertical",
};
