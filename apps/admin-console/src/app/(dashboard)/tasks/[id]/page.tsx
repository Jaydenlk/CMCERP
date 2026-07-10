"use client";

// 任务详情页 —— 《任务卡》T14 交付物。
// 承载：状态流转按钮（派发/审核/返工）、进度阶段展示、交付要求编辑入口。
//
// 边界场景①（任务卡 STOP 点，line 733）核心落点：已完成任务的"编辑交付要求"
// 按钮在本页**始终可见可点**（不做前端 disabled 掩盖），点击后走真实
// `PATCH /api/tasks/:id` 请求，本 route.ts 已改薄代理转发真实 `apps/api`
// `task.service.ts` `updateTask()`（fanout/task 接线），非 `pending_dispatch`
// 状态下真实后端会返回 409，前端应看到场景化错误提示而非静默失败——这是
// "前端不得假装后端会拦截"红线的正面实现：真交互、真请求、真拒绝。
import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Badge, Button } from "@mediahub/ui-desktop";
import {
  PROGRESS_STAGE_ORDER,
  TASK_PRIORITY_LABEL,
  TASK_PROGRESS_STAGE_LABEL,
  TASK_STATUS_LABEL,
} from "../../../../lib/mock-task-types";
import styles from "./detail.module.css";

interface TaskDetailResponse {
  data: {
    task: {
      id: string;
      taskNo: string;
      title: string;
      description: string;
      status: string;
      progressStage: string;
      priority: string;
      deliverableType: string;
      deliverableDeadline: string;
      shootLocation: string;
      requiredHeadcount: number;
      reworkCount: number;
      originalVideoUrl?: string;
      cloudDriveLink?: string;
    };
    assignments: Array<{ id: string; inviteeMemberId?: string; confirmStatus: string; method: string }>;
    approvals: Array<{
      id: string;
      reviewRound: string;
      decision: string;
      comment: string | null;
      approverMemberId: string;
    }>;
  };
}

export default function TaskDetailPage(): React.ReactElement {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const taskId = params.id;

  const [detail, setDetail] = useState<TaskDetailResponse["data"] | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [actionMessage, setActionMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [editDeadline, setEditDeadline] = useState("");
  const [showDispatchForm, setShowDispatchForm] = useState(false);
  const [inviteeId, setInviteeId] = useState("mock-member-staff-001");
  const [reworkComment, setReworkComment] = useState("");
  const [showReworkForm, setShowReworkForm] = useState(false);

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
      setActionMessage({ tone: "error", text: body.error?.message ?? "操作失败" });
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
      setActionMessage({ tone: "error", text: body.error?.message ?? "派发失败" });
      return;
    }
    setActionMessage({ tone: "success", text: "已发起指派+确认邀请，等待对方接收" });
    setShowDispatchForm(false);
    void load();
  }

  async function handleReview(decision: "approved" | "rework_required"): Promise<void> {
    setActionMessage(null);
    if (decision === "rework_required" && !reworkComment) {
      setActionMessage({ tone: "error", text: "返工需要填写理由，让接手人知道具体改哪里" });
      return;
    }
    const res = await fetch(`/api/tasks/${taskId}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision, comment: decision === "rework_required" ? reworkComment : undefined }),
    });
    const body = await res.json();
    if (!res.ok) {
      setActionMessage({ tone: "error", text: body.error?.message ?? "操作失败" });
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
  const deptApproved = approvals.some((a) => a.reviewRound === "final_by_department_head" && a.decision === "approved");
  const instructorApproved = approvals.some(
    (a) => a.reviewRound === "final_by_instructor_or_chair_deputy" && a.decision === "approved",
  );

  return (
    <div className={styles.container}>
      <button type="button" className={styles.backLink} onClick={() => router.push("/tasks")}>
        ← 返回任务列表
      </button>

      <div className={styles.headerRow}>
        <div>
          <div className={styles.taskNo}>{task.taskNo}</div>
          <h1 className={styles.title}>{task.title}</h1>
        </div>
        <Badge tone="info">{TASK_STATUS_LABEL[task.status as keyof typeof TASK_STATUS_LABEL]}</Badge>
      </div>

      {actionMessage ? (
        <div className={actionMessage.tone === "error" ? styles.errorBanner : styles.successBanner} role="alert">
          {actionMessage.text}
        </div>
      ) : null}

      <section className={styles.card}>
        <h2 className={styles.sectionTitle}>基本信息</h2>
        <dl className={styles.infoGrid}>
          <div>
            <dt>拍摄地点</dt>
            <dd>{task.shootLocation}</dd>
          </div>
          <div>
            <dt>交付物类型</dt>
            <dd>{task.deliverableType}</dd>
          </div>
          <div>
            <dt>交付截止</dt>
            <dd>{new Date(task.deliverableDeadline).toLocaleDateString("zh-CN")}</dd>
          </div>
          <div>
            <dt>优先级</dt>
            <dd>{TASK_PRIORITY_LABEL[task.priority as keyof typeof TASK_PRIORITY_LABEL]}</dd>
          </div>
          <div>
            <dt>需求人数</dt>
            <dd>{task.requiredHeadcount}</dd>
          </div>
          {task.reworkCount > 0 ? (
            <div>
              <dt>返工次数</dt>
              <dd className={styles.reworkFlag}>第 {task.reworkCount} 次返工</dd>
            </div>
          ) : null}
        </dl>
      </section>

      <section className={styles.card}>
        <h2 className={styles.sectionTitle}>进度阶段</h2>
        <ol className={styles.progressTrack}>
          {PROGRESS_STAGE_ORDER.map((stage, idx) => {
            const currentIdx = PROGRESS_STAGE_ORDER.indexOf(task.progressStage as (typeof PROGRESS_STAGE_ORDER)[number]);
            const state = idx < currentIdx ? "done" : idx === currentIdx ? "current" : "upcoming";
            return (
              <li key={stage} className={`${styles.progressStep} ${styles[state]}`}>
                {TASK_PROGRESS_STAGE_LABEL[stage]}
              </li>
            );
          })}
        </ol>
      </section>

      {approvals.length > 0 || task.status === "pending_review" ? (
        <section className={styles.card}>
          <h2 className={styles.sectionTitle}>审核进度</h2>
          <div className={styles.reviewProgressRow}>
            <Badge tone={deptApproved ? "success" : "neutral"}>{deptApproved ? "部长已过" : "部长未过"}</Badge>
            <Badge tone={instructorApproved ? "success" : "neutral"}>
              {instructorApproved ? "指导老师已过" : "指导老师未过"}
            </Badge>
          </div>
          {approvals.length === 0 ? <p className={styles.hint}>该任务尚无审核记录</p> : null}
          <ul className={styles.approvalList}>
            {approvals.map((a) => (
              <li key={a.id}>
                {a.reviewRound === "final_by_department_head" ? "部长终审" : a.reviewRound === "final_by_instructor_or_chair_deputy" ? "指导老师/主席终审" : a.reviewRound}
                ：{a.decision === "approved" ? "通过" : a.decision === "rework_required" ? "要求返工" : a.decision}
                {a.comment ? `（${a.comment}）` : ""}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className={styles.card}>
        <h2 className={styles.sectionTitle}>操作</h2>
        <div className={styles.actionsRow}>
          {task.status === "pending_dispatch" ? (
            <Button variant="primary" onClick={() => setShowDispatchForm((v) => !v)}>
              派发
            </Button>
          ) : null}

          {/* 边界场景①核心控件：不因 status!=='pending_dispatch' 而 disabled/隐藏，
              始终可点，真实提交给后端由后端拒绝（任务卡 STOP 点要求）。 */}
          <Button variant="secondary" onClick={() => setEditing((v) => !v)} title="仅待派发状态下端点允许保存">
            编辑交付要求
          </Button>

          {task.status === "pending_review" ? (
            <>
              <Button variant="primary" onClick={() => void handleReview("approved")}>
                审核通过
              </Button>
              <Button variant="danger" onClick={() => setShowReworkForm((v) => !v)}>
                要求返工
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

        {showReworkForm ? (
          <div className={styles.inlineForm}>
            <label className={styles.wideField}>
              <span>返工理由（必填）</span>
              <textarea value={reworkComment} onChange={(e) => setReworkComment(e.target.value)} rows={3} />
            </label>
            <Button variant="danger" onClick={() => void handleReview("rework_required")}>
              确认要求返工
            </Button>
          </div>
        ) : null}
      </section>

      {assignments.length > 0 ? (
        <section className={styles.card}>
          <h2 className={styles.sectionTitle}>派发记录</h2>
          <ul className={styles.approvalList}>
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
  );
}
