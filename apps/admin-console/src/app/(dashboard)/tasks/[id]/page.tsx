"use client";

// 任务详情页 —— 《任务卡》T14 交付物，波G 视觉收口旗舰页（严格照
// `任务详情.dc.html` 原型收口：状态流转 + 创意视频双审 + 真实后端拒绝）。
//
// 边界场景①（任务卡 STOP 点，line 733）核心落点：已完成任务的"编辑交付要求"
// 按钮在本页**始终可见可点**（不做前端 disabled 掩盖），点击后走真实
// `PATCH /api/tasks/:id` 请求，本 route.ts 已改薄代理转发真实 `apps/api`
// `task.service.ts` `updateTask()`（fanout/task 接线），非 `pending_dispatch`
// 状态下真实后端会返回 409，前端应看到场景化错误提示而非静默失败——这是
// "前端不得假装后端会拦截"红线的正面实现：真交互、真请求、真拒绝。
//
// 【波G 视觉收口，逻辑零改动】以下 handler（load/handleSaveEdit/handleDispatch/
// handleReview）请求路径、方法、body 与判定条件与收口前逐字一致，只多读了
// 响应体里本就存在但此前被忽略的字段用于视觉呈现：
// - `actionMessage` 新增 `code` 字段，读取 `body.error?.code`——真实后端
//   `{error:{code,message}}` 包络本就含 `code`（如 409/422 场景化码），此前
//   只显示 message，现在按原型"服务端拦下了这步操作"横幅同时展示 code，
//   是同一响应体的更完整展示，不是新请求/新判定。
// - `task`/`approvals` 类型新增 `deliverableCount`/`deliverableFormat`/
//   `deliverableUsage`/`createdAt`（task）与 `createdAt`/`decidedAt`
//   （approval）——均是真实 `toTaskView()`/`ApprovalRecord` 已经在返回体里
//   携带、此前页面 TS 接口未声明因而被丢弃的字段（`route.ts` 全程原样透传
//   真实响应体，见其头部注释），本次补全类型使其可渲染，不改 route.ts、
//   不改请求形状。
import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Badge, Button } from "@mediahub/ui-desktop";
import {
  PROGRESS_STAGE_ORDER,
  TASK_PRIORITY_LABEL,
  TASK_PROGRESS_STAGE_LABEL,
  TASK_STATUS_LABEL,
  TASK_STATUS_TONE,
  type TaskPriority,
  type TaskProgressStage,
  type TaskStatus,
} from "../../../../lib/mock-task-types";
import styles from "./detail.module.css";

interface ApprovalView {
  id: string;
  reviewRound: string;
  decision: string;
  comment: string | null;
  approverMemberId: string;
  /** 见文件头注释：真实响应体已含，此前类型未声明。 */
  createdAt?: string;
  decidedAt?: string | null;
}

interface TaskDetailResponse {
  data: {
    task: {
      id: string;
      taskNo: string;
      title: string;
      description: string;
      status: TaskStatus;
      progressStage: TaskProgressStage;
      priority: TaskPriority;
      deliverableType: string;
      deliverableCount?: number | null;
      deliverableFormat?: string | null;
      deliverableUsage?: string | null;
      deliverableDeadline: string;
      shootLocation: string;
      requiredHeadcount: number;
      reworkCount: number;
      originalVideoUrl?: string | null;
      cloudDriveLink?: string | null;
      createdAt?: string;
    };
    assignments: Array<{ id: string; inviteeMemberId?: string; confirmStatus: string; method: string }>;
    approvals: ApprovalView[];
  };
}

const REVIEW_ROUND_LABEL: Record<string, string> = {
  initial_by_project_leader: "项目负责人初审",
  final_by_department_head: "部长终审",
  final_by_instructor_or_chair_deputy: "指导老师/主席终审",
  sole_by_department_head: "部长审核",
  sole_by_equipment_manager_or_department_head: "设备管理员/部长审核",
  sole_by_department_head_or_instructor_chair: "部长/指导老师审核",
};

const DECISION_LABEL: Record<string, string> = {
  pending: "待审",
  approved: "已通过",
  rejected: "已驳回",
  rework_required: "需返工",
};

function decisionTone(decision: string): "success" | "danger" | "warning" | "neutral" {
  if (decision === "approved") return "success";
  if (decision === "rejected" || decision === "rework_required") return "danger";
  return "neutral";
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatRelativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  const diffMin = Math.round((Date.now() - then) / 60000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  return formatDateTime(iso);
}

export default function TaskDetailPage(): React.ReactElement {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const taskId = params.id;

  const [detail, setDetail] = useState<TaskDetailResponse["data"] | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [actionMessage, setActionMessage] = useState<{ tone: "error" | "success"; text: string; code?: string } | null>(
    null,
  );
  const [editing, setEditing] = useState(false);
  const [editDeadline, setEditDeadline] = useState("");
  const [showDispatchForm, setShowDispatchForm] = useState(false);
  const [inviteeId, setInviteeId] = useState("mock-member-staff-001");
  const [reworkComment, setReworkComment] = useState("");
  const [showReworkForm, setShowReworkForm] = useState(false);
  const [reworkError, setReworkError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetch(`/api/tasks/${taskId}`);
    if (res.status === 404) {
      setNotFound(true);
      setLoading(false);
      return;
    }
    const body: TaskDetailResponse = await res.json();
    setDetail(body.data);
    setEditDeadline(body.data.task.deliverableDeadline.slice(0, 10));
    setLoading(false);
  }, [taskId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSaveEdit(): Promise<void> {
    setActionMessage(null);
    const res = await fetch(`/api/tasks/${taskId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deliverableDeadline: new Date(editDeadline).toISOString() }),
    });
    const body = await res.json();
    if (!res.ok) {
      setActionMessage({ tone: "error", text: body.error?.message ?? "操作失败", code: body.error?.code });
      return;
    }
    setActionMessage({ tone: "success", text: "交付要求已更新" });
    setEditing(false);
    void load();
  }

  async function handleDispatch(): Promise<void> {
    setActionMessage(null);
    const res = await fetch(`/api/tasks/${taskId}/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method: "assign_confirm", inviteeMemberId: inviteeId, role: "both" }),
    });
    const body = await res.json();
    if (!res.ok) {
      setActionMessage({ tone: "error", text: body.error?.message ?? "派发失败", code: body.error?.code });
      return;
    }
    setActionMessage({ tone: "success", text: "已发起指派+确认邀请，等待对方接收" });
    setShowDispatchForm(false);
    void load();
  }

  async function handleReview(decision: "approved" | "rework_required", comment?: string): Promise<void> {
    setActionMessage(null);
    if (decision === "rework_required" && !comment) {
      setActionMessage({ tone: "error", text: "返工需要填写理由，让接手人知道具体改哪里" });
      return;
    }
    const res = await fetch(`/api/tasks/${taskId}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision, comment: decision === "rework_required" ? comment : undefined }),
    });
    const body = await res.json();
    if (!res.ok) {
      setActionMessage({ tone: "error", text: body.error?.message ?? "操作失败", code: body.error?.code });
      return;
    }
    setActionMessage({
      tone: "success",
      text: decision === "approved" ? "审核通过" : "已要求返工",
    });
    setShowReworkForm(false);
    setReworkComment("");
    void load();
  }

  function openReworkForm(): void {
    setReworkError(false);
    setReworkComment("");
    setShowReworkForm(true);
  }

  function confirmRework(): void {
    if (!reworkComment.trim()) {
      setReworkError(true);
      return;
    }
    void handleReview("rework_required", reworkComment.trim());
  }

  if (loading) {
    return <div className={styles.loading}>加载中…</div>;
  }
  if (notFound || !detail) {
    return (
      <div className={styles.container}>
        <p>没找到这条记录，可能已经被删掉了</p>
        <Button variant="secondary" onClick={() => router.push("/tasks")}>
          返回任务列表
        </Button>
      </div>
    );
  }

  const { task, assignments, approvals } = detail;
  const deptApproval = approvals.find((a) => a.reviewRound === "final_by_department_head");
  const instructorApproval = approvals.find((a) => a.reviewRound === "final_by_instructor_or_chair_deputy");
  const deptApproved = deptApproval?.decision === "approved";
  const instructorApproved = instructorApproval?.decision === "approved";
  const showReviewSection = approvals.length > 0 || task.status === "pending_review";
  const submissionUrl = task.originalVideoUrl || task.cloudDriveLink;

  const sortedLog = [...approvals].sort((a, b) => {
    const ta = new Date(a.decidedAt ?? a.createdAt ?? 0).getTime();
    const tb = new Date(b.decidedAt ?? b.createdAt ?? 0).getTime();
    return tb - ta;
  });

  const currentStageIdx = PROGRESS_STAGE_ORDER.indexOf(task.progressStage);

  return (
    <div className={styles.container}>
      <div className={styles.breadcrumb}>
        <button type="button" className={styles.breadcrumbLink} onClick={() => router.push("/tasks")}>
          任务
        </button>
        <span>›</span>
        <span className={styles.breadcrumbCurrent}>{task.title}</span>
        <span className={styles.taskNo}>{task.taskNo}</span>
      </div>

      <div className={styles.headerRow}>
        <div className={styles.headerMain}>
          <div className={styles.badgeRow}>
            <Badge tone={TASK_STATUS_TONE[task.status]} dot>
              {TASK_STATUS_LABEL[task.status]}
            </Badge>
            <Badge tone={task.priority === "urgent" || task.priority === "high" ? "danger" : "neutral"}>
              {TASK_PRIORITY_LABEL[task.priority]}
            </Badge>
            {task.reworkCount > 0 ? <Badge tone="warning">第 {task.reworkCount} 次返工</Badge> : null}
          </div>
          <h1 className={styles.title}>{task.title}</h1>
          {task.description ? <p className={styles.description}>{task.description}</p> : null}
        </div>
      </div>

      {actionMessage?.tone === "error" ? (
        <div className={styles.rejectBanner} role="alert">
          <div className={styles.rejectBannerHead}>
            {actionMessage.code ? <span className={styles.rejectCode}>{actionMessage.code}</span> : null}
            <span className={styles.rejectTitle}>服务端拦下了这步操作</span>
            <button
              type="button"
              className={styles.rejectDismiss}
              onClick={() => setActionMessage(null)}
              aria-label="关闭提示"
            >
              ✕
            </button>
          </div>
          <div className={styles.rejectText}>{actionMessage.text}</div>
        </div>
      ) : null}
      {actionMessage?.tone === "success" ? (
        <div className={styles.successBanner} role="status">
          {actionMessage.text}
        </div>
      ) : null}

      <section className={styles.card}>
        <div className={styles.cardTitleMono}>进度阶段</div>
        <div className={styles.stageTrack}>
          {PROGRESS_STAGE_ORDER.map((stage, idx) => {
            const state = idx < currentStageIdx ? "done" : idx === currentStageIdx ? "current" : "upcoming";
            return (
              <div key={stage} className={styles.stageStep}>
                <div className={styles.stageLineRow}>
                  <span className={`${styles.stageLine} ${idx === 0 ? styles.stageLineHidden : ""} ${idx <= currentStageIdx ? styles.stageLineOn : ""}`} />
                  <span className={`${styles.stageDot} ${styles[`stageDot_${state}`]}`}>
                    {state === "done" ? "✓" : idx + 1}
                  </span>
                  <span
                    className={`${styles.stageLine} ${idx === PROGRESS_STAGE_ORDER.length - 1 ? styles.stageLineHidden : ""} ${idx < currentStageIdx ? styles.stageLineOn : ""}`}
                  />
                </div>
                <div className={`${styles.stageLabel} ${state !== "upcoming" ? styles.stageLabelOn : ""}`}>
                  {TASK_PROGRESS_STAGE_LABEL[stage]}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {showReviewSection ? (
        <section className={styles.card}>
          <div className={styles.cardTitle}>审核进度</div>
          <div className={styles.reviewRows}>
            <ReviewRow label="部长终审" approval={deptApproval} />
            <ReviewRow label="指导老师/主席终审" approval={instructorApproval} />
          </div>
          <div className={styles.gateHint}>
            <span aria-hidden="true">⚑</span>
            <span>
              {task.status === "reworking"
                ? "任务已退回返工，等待重新提交后审核会重新走一遍。"
                : deptApproved && instructorApproved
                  ? "各道审核均已通过。"
                  : deptApproved
                    ? "部长已通过，正等待指导老师/主席终审。"
                    : "需部长与指导老师/主席两道审核都通过，创意视频任务才算完成双审（业务类型不同，实际要求的审核道数以真实后端判定为准）。"}
            </span>
          </div>
        </section>
      ) : null}

      <div className={styles.twoCol}>
        <div className={styles.mainCol}>
          {submissionUrl ? (
            <section className={styles.card}>
              <div className={styles.cardTitle}>提交物</div>
              <div className={styles.submissionRow}>
                <div className={styles.submissionThumb} aria-hidden="true">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M8 5.5v13l11-6.5z" />
                  </svg>
                </div>
                <div className={styles.submissionMeta}>
                  <div className={styles.submissionName}>{task.deliverableType || "交付物"}</div>
                  <div className={styles.submissionSub}>
                    {task.deliverableCount ? `${task.deliverableCount} 份 · ` : ""}
                    {task.deliverableFormat ? `${task.deliverableFormat} · ` : ""}第 {task.reworkCount + 1} 版
                  </div>
                </div>
                <a href={submissionUrl} target="_blank" rel="noreferrer" className={styles.submissionAction}>
                  预览
                </a>
              </div>
            </section>
          ) : null}

          <section className={styles.card}>
            <div className={styles.cardTitle}>可执行操作</div>
            <p className={styles.actionsHint}>
              操作是否成立由服务端判定——这里不会预先灰掉按钮，点了才知道行不行（真实 409/422 会以场景化提示返回）。
            </p>
            <div className={styles.actionsRow}>
              {task.status === "pending_dispatch" ? (
                <Button variant="primary" onClick={() => setShowDispatchForm((v) => !v)}>
                  派发
                </Button>
              ) : null}

              {/* 边界场景①核心控件：不因 status!=='pending_dispatch' 而 disabled/隐藏，
                  始终可点，真实提交给后端由后端拒绝（任务卡 STOP 点要求）。 */}
              <Button variant="secondary" onClick={() => setEditing((v) => !v)} title="仅待派发状态下端点允许保存">
                改交付要求
              </Button>

              {task.status === "pending_review" ? (
                <>
                  <Button variant="primary" onClick={() => void handleReview("approved")}>
                    审核通过
                  </Button>
                  <Button variant="danger" onClick={openReworkForm}>
                    驳回重做
                  </Button>
                </>
              ) : null}
            </div>

            {showDispatchForm ? (
              <div className={styles.inlineForm}>
                <label>
                  <span>受邀人</span>
                  <select value={inviteeId} onChange={(e) => setInviteeId(e.target.value)}>
                    <option value="mock-member-staff-001">陈干事</option>
                    <option value="mock-member-staff-002">刘干事</option>
                  </select>
                </label>
                <Button variant="primary" onClick={() => void handleDispatch()}>
                  确认发起指派+确认
                </Button>
              </div>
            ) : null}

            {editing ? (
              <div className={styles.inlineForm}>
                <label>
                  <span>交付截止日期</span>
                  <input type="date" value={editDeadline} onChange={(e) => setEditDeadline(e.target.value)} />
                </label>
                <Button variant="primary" onClick={() => void handleSaveEdit()}>
                  保存
                </Button>
              </div>
            ) : null}
          </section>

          {assignments.length > 0 ? (
            <section className={styles.card}>
              <div className={styles.cardTitle}>派发记录</div>
              <ul className={styles.plainList}>
                {assignments.map((a) => (
                  <li key={a.id}>
                    {a.method === "assign_confirm" ? "指派+确认" : a.method === "direct_assign" ? "直接指派" : "任务广场"} ·{" "}
                    {a.confirmStatus === "confirmed" ? "已确认" : a.confirmStatus === "awaiting_confirmation" ? "待接收" : a.confirmStatus}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>

        <div className={styles.sideCol}>
          <section className={styles.card}>
            <div className={styles.cardTitle}>任务信息</div>
            <div className={styles.infoRows}>
              <InfoRow label="拍摄地点" value={task.shootLocation} />
              <InfoRow
                label="交付要求"
                value={`${task.deliverableType}${task.deliverableCount ? ` · ${task.deliverableCount} 份` : ""}`}
              />
              <InfoRow label="交付截止" value={formatDateTime(task.deliverableDeadline)} tone="danger" />
              {task.deliverableUsage ? <InfoRow label="用途" value={task.deliverableUsage} /> : null}
              <InfoRow label="需求人数" value={String(task.requiredHeadcount)} />
            </div>
          </section>

          <section className={styles.card}>
            <div className={styles.cardTitle}>操作记录</div>
            {sortedLog.length === 0 ? (
              <p className={styles.emptyHint}>
                该任务尚无审核记录。
                {task.createdAt ? ` 任务创建于 ${formatRelativeTime(task.createdAt)}。` : ""}
              </p>
            ) : (
              <ul className={styles.logList}>
                {sortedLog.map((a) => (
                  <li key={a.id} className={styles.logRow}>
                    <span className={`${styles.logDot} ${styles[`logDot_${decisionTone(a.decision)}`]}`} />
                    <div className={styles.logBody}>
                      <div className={styles.logText}>
                        {REVIEW_ROUND_LABEL[a.reviewRound] ?? a.reviewRound}：{DECISION_LABEL[a.decision] ?? a.decision}
                        {a.comment ? `（${a.comment}）` : ""}
                      </div>
                      <div className={styles.logTime}>
                        {a.decidedAt || a.createdAt ? formatRelativeTime((a.decidedAt || a.createdAt)!) : ""}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      {showReworkForm ? (
        <div className={styles.modalOverlay} onClick={() => setShowReworkForm(false)}>
          <div className={styles.modalCard} onClick={(e) => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <div className={styles.modalTitle}>驳回重做</div>
              <p className={styles.modalSubtitle}>驳回会把任务退回给负责人返工。写清楚问题，能少一轮来回。</p>
            </div>
            <div className={styles.modalBody}>
              <textarea
                value={reworkComment}
                onChange={(e) => {
                  setReworkComment(e.target.value);
                  setReworkError(false);
                }}
                placeholder="例如：片头 5s 冗余，节奏偏慢；建议高光前置。"
                rows={4}
                className={styles.modalTextarea}
              />
              {reworkError ? <div className={styles.modalError}>写一句驳回理由再提交吧～</div> : null}
            </div>
            <div className={styles.modalFooter}>
              <Button variant="secondary" onClick={() => setShowReworkForm(false)}>
                取消
              </Button>
              <Button variant="danger" onClick={confirmRework}>
                确认驳回
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function InfoRow({ label, value, tone }: { label: string; value: string; tone?: "danger" }): React.ReactElement {
  return (
    <div className={styles.infoRow}>
      <span className={styles.infoLabel}>{label}</span>
      <span className={`${styles.infoValue} ${tone === "danger" ? styles.infoValueDanger : ""}`}>{value}</span>
    </div>
  );
}

function ReviewRow({ label, approval }: { label: string; approval?: ApprovalView }): React.ReactElement {
  const decision = approval?.decision ?? "pending";
  const tone = decisionTone(decision);
  return (
    <div className={styles.reviewRow}>
      <div className={styles.reviewAvatar}>{label.slice(0, 1)}</div>
      <div className={styles.reviewMain}>
        <div className={styles.reviewLabel}>{label}</div>
        {approval?.comment ? <div className={styles.reviewComment}>{approval.comment}</div> : null}
      </div>
      <Badge tone={tone}>{DECISION_LABEL[decision] ?? decision}</Badge>
    </div>
  );
}
