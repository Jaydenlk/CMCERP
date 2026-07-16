"use client";

// 报名列表 —— 《任务卡》T41 交付物。
//
// 设计诊断（frontend-logic-design L0/L2 + ui-ux-pro-max，任务卡 step 1 强制项）：
// - 分类维度：招新是两条独立业务线——"报名审批"（本页）与"邀请码管理"
//   （`/recruitment/invite-codes`）——数据源、操作者心智均不同，不用 Tab 合并，
//   两个独立子路由，互斥穷尽（MECE：报名走飞书表单同步，邀请码走网页生成，
//   两者不存在信息重叠区）。
// - L0 概览 + 一键确定性操作：表格每行直接提供"通过/驳回"按钮（同 T21
//   借还审批队列模式），不做侧栏/详情页跳转——报名信息字段少（姓名/手机/
//   邮箱/状态/同步时间），无需下钻查看。
// - 入口暗示（避免"入口缺失"问题）：批量审批走 Bot 深链页
//   （`/recruitment/applications/batch?token=`），本页面顶部有效果提示区显式
//   说明"≥5人走 Bot 深链批量审批，不在本页操作"，防止用户在列表页找批量入口
//   找不到而以为功能缺失（PRD §4.13"审批分流"判据：少量走 Bot 内确认，
//   ≥5人走网页批量——批量入口由 Bot 主动下发链接，非本页常规导航可达，属于
//   合规的"孤岛页面"）。
//
// 数据同步展示（任务卡交付物"同步状态展示 lastSyncedAt"）：页面头部展示
// 最近一次成功同步时间；同步延迟/失败场景由后端语义保证（《接口》§3.11 行1
// 异常测试要点：接口返回上次成功同步数据+`lastSyncedAt`，不报错致页面空白），
// 前端只负责展示该字段，不做本地"同步中"轮询模拟。
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Table, type TableColumn } from "@mediahub/ui-desktop";
import styles from "./applications.module.css";

/** `RecruitmentApplication`（真实后端实体形状，见
 * `apps/api/src/modules/recruitment/entities/recruitment-application.entity.ts`）。 */
export type RecruitmentApplicationStatus = "submitted" | "pending_review" | "approved" | "rejected" | "onboarded";

export interface RecruitmentApplication {
  id: string;
  name: string;
  phone: string;
  email: string;
  status: RecruitmentApplicationStatus;
  lastSyncedAt: string | null;
}

const RECRUITMENT_APPLICATION_STATUS_LABEL: Record<RecruitmentApplicationStatus, string> = {
  submitted: "已提交",
  pending_review: "待审批",
  approved: "已通过",
  rejected: "已驳回",
  onboarded: "已入职",
};

const STATUS_TONE: Record<RecruitmentApplicationStatus, "neutral" | "info" | "success" | "warning" | "danger"> = {
  submitted: "neutral",
  pending_review: "warning",
  approved: "success",
  rejected: "danger",
  onboarded: "info",
};

const STATUS_OPTIONS: { value: RecruitmentApplicationStatus | ""; label: string }[] = [
  { value: "", label: "全部状态" },
  { value: "pending_review", label: "待审批" },
  { value: "approved", label: "已通过" },
  { value: "rejected", label: "已驳回" },
  { value: "onboarded", label: "已入职" },
];

type LoadState =
  | { kind: "loading" }
  | { kind: "forbidden"; message: string }
  | { kind: "ready"; data: RecruitmentApplication[]; lastSyncedAt: string | null };

function formatDateTime(iso: string | null): string {
  if (!iso) return "尚未同步";
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export default function RecruitmentApplicationsPage(): React.ReactElement {
  const router = useRouter();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [status, setStatus] = useState<RecruitmentApplicationStatus | "">("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  async function load(): Promise<void> {
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    const res = await fetch(`/api/recruitment/applications?${params.toString()}`);
    const body = await res.json();
    if (res.status === 403) {
      setState({ kind: "forbidden", message: body.error?.message ?? "需要部长/主席/指导老师权限" });
      return;
    }
    setState({ kind: "ready", data: body.data ?? [], lastSyncedAt: body.meta?.lastSyncedAt ?? null });
  }

  useEffect(() => {
    void load();
  }, [status]);

  async function handleReview(id: string, decision: "approved" | "rejected"): Promise<void> {
    setBusyId(id);
    setMessage(null);
    const res = await fetch(`/api/recruitment/applications/${id}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
    });
    const body = await res.json();
    if (!res.ok) {
      setMessage({ tone: "error", text: body.error?.message ?? "操作失败" });
      setBusyId(null);
      return;
    }
    setMessage({ tone: "success", text: decision === "approved" ? "已通过，等待入职" : "已驳回该报名" });
    setBusyId(null);
    void load();
  }

  const columns: TableColumn<RecruitmentApplication>[] = [
    { key: "name", header: "姓名", width: "100px", render: (a) => a.name },
    { key: "phone", header: "手机号", width: "130px", render: (a) => a.phone },
    { key: "email", header: "邮箱", render: (a) => a.email },
    {
      key: "status",
      header: "状态",
      width: "100px",
      render: (a) => <Badge tone={STATUS_TONE[a.status]}>{RECRUITMENT_APPLICATION_STATUS_LABEL[a.status]}</Badge>,
    },
    { key: "lastSyncedAt", header: "同步时间", width: "150px", render: (a) => formatDateTime(a.lastSyncedAt) },
    {
      key: "actions",
      header: "操作",
      width: "160px",
      render: (a) =>
        a.status === "pending_review" ? (
          <div className={styles.rowActions}>
            <button
              type="button"
              className={styles.actionLinkDanger}
              disabled={busyId === a.id}
              onClick={() => void handleReview(a.id, "rejected")}
            >
              驳回
            </button>
            <button
              type="button"
              className={styles.actionLinkPrimary}
              disabled={busyId === a.id}
              onClick={() => void handleReview(a.id, "approved")}
            >
              {busyId === a.id ? "处理中…" : "通过"}
            </button>
          </div>
        ) : (
          <span className={styles.noAction}>—</span>
        ),
    },
  ];

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>招新报名</h1>
        <button type="button" className={styles.actionLinkPrimary} onClick={() => router.push("/recruitment/invite-codes")}>
          邀请码管理 →
        </button>
      </div>
      <p className={styles.hint}>
        数据来自飞书表单只读同步 · 最近同步：
        {state.kind === "ready" ? formatDateTime(state.lastSyncedAt) : "…"}
      </p>

      <div className={styles.batchHint}>
        单条报名直接在本页行内通过/驳回；一批（≥5人）报名由 Bot 在飞书对话里给出批量审批链接，
        跳转到网页批量处理，不在本页手动发起。
      </div>

      {message ? (
        <div className={styles.messageBanner} data-tone={message.tone} role="status">
          {message.text}
        </div>
      ) : null}

      {state.kind === "forbidden" ? (
        <div className={styles.messageBanner} data-tone="error" role="status">
          {state.message}
        </div>
      ) : (
        <>
          <div className={styles.filters}>
            <label className={styles.filterField}>
              <span>状态</span>
              <select value={status} onChange={(e) => setStatus(e.target.value as RecruitmentApplicationStatus | "")}>
                {STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {state.kind === "loading" ? (
            <div className={styles.loading}>加载中…</div>
          ) : (
            <Table columns={columns} rows={state.data} rowKey={(a) => a.id} emptyMessage="没有符合条件的报名记录" />
          )}
        </>
      )}
    </div>
  );
}
