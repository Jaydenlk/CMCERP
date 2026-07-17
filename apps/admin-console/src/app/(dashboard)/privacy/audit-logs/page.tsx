"use client";

// 审计日志 —— D1-PRIVACY 交付物（docs/12 §7.3"审计日志查询表格：谁在什么
// 时候查看了谁的数据、纠纷排查记录"，`GET /audit-logs` 权限 `DH+|+SA`）。
//
// 权限口子复用（硬约束，同 T22/T38 先例）：403 判定完全由后端决定，本页
// 收到 403 响应后才渲染拦截态，不在前端本地预判角色。
import { useEffect, useState } from "react";
import { Badge, Pagination, Table, type TableColumn } from "@mediahub/ui-desktop";
import {
  AUDIT_ACTION_TYPE_LABEL,
  AUDIT_ACTION_TYPE_TONE,
  formatDateTime,
  type AuditActionType,
  type AuditLog,
} from "../../../../lib/privacy-types";
import { PrivacyTabs } from "../PrivacyTabs";
import styles from "../privacy.module.css";

const ACTION_TYPE_OPTIONS: { value: AuditActionType | ""; label: string }[] = [
  { value: "", label: "全部动作" },
  { value: "view_other_member_data", label: "查看他人数据" },
  { value: "export_data", label: "导出数据" },
  { value: "config_change", label: "配置变更" },
  { value: "privilege_escalation_query", label: "越权查询" },
];

type LoadState =
  | { kind: "loading" }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; rows: AuditLog[]; total: number };

export default function AuditLogsPage(): React.ReactElement {
  const [actionType, setActionType] = useState<AuditActionType | "">("");
  const [targetMemberId, setTargetMemberId] = useState("");
  const [actorMemberId, setActorMemberId] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [state, setState] = useState<LoadState>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    const params = new URLSearchParams();
    if (actionType) params.set("actionType", actionType);
    if (targetMemberId) params.set("targetMemberId", targetMemberId);
    if (actorMemberId) params.set("actorMemberId", actorMemberId);
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));

    fetch(`/api/audit-logs?${params.toString()}`)
      .then(async (res) => {
        const body = await res.json();
        if (cancelled) return;
        if (res.status === 403) {
          setState({ kind: "forbidden", message: body.error?.message ?? "只有部长/主席/系统管理员可以查询审计日志" });
          return;
        }
        if (!res.ok) {
          setState({ kind: "error", message: body.error?.message ?? "加载失败" });
          return;
        }
        setState({ kind: "ready", rows: body.data ?? [], total: body.meta?.total ?? 0 });
      })
      .catch(() => {
        if (!cancelled) setState({ kind: "error", message: "系统开小差了，请稍后再试" });
      });
    return () => {
      cancelled = true;
    };
  }, [actionType, targetMemberId, actorMemberId, page, pageSize]);

  const columns: TableColumn<AuditLog>[] = [
    {
      key: "actionType",
      header: "动作",
      width: "120px",
      render: (r) => <Badge tone={AUDIT_ACTION_TYPE_TONE[r.actionType]}>{AUDIT_ACTION_TYPE_LABEL[r.actionType]}</Badge>,
    },
    { key: "actorMemberId", header: "操作人", width: "110px", render: (r) => `${r.actorMemberId.slice(0, 8)}…` },
    {
      key: "targetMemberId",
      header: "涉及成员",
      width: "110px",
      render: (r) => (r.targetMemberId ? `${r.targetMemberId.slice(0, 8)}…` : "—"),
    },
    { key: "targetEntityType", header: "对象类型", width: "120px", render: (r) => r.targetEntityType },
    { key: "justification", header: "理由", render: (r) => <span className={styles.justificationCell}>{r.justification ?? "—"}</span> },
    { key: "createdAt", header: "发生时间", width: "150px", render: (r) => formatDateTime(r.createdAt) },
  ];

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>数据与隐私</h1>
        <p className={styles.subtitle}>审计日志查询 · 用于纠纷排查——谁在什么时候查看了谁的数据</p>
      </div>

      <PrivacyTabs />

      <section className={styles.card}>
        {state.kind === "forbidden" ? (
          <div className={styles.forbidden} role="alert">
            <p className={styles.forbiddenTitle}>{state.message}</p>
          </div>
        ) : (
          <>
            <div className={styles.filters}>
              <label className={styles.filterField}>
                <span>动作类型</span>
                <select
                  value={actionType}
                  onChange={(e) => {
                    setActionType(e.target.value as AuditActionType | "");
                    setPage(1);
                  }}
                >
                  {ACTION_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.filterField}>
                <span>涉及成员 ID</span>
                <input
                  value={targetMemberId}
                  placeholder="被查看成员的 UUID"
                  onChange={(e) => {
                    setTargetMemberId(e.target.value);
                    setPage(1);
                  }}
                />
              </label>
              <label className={styles.filterField}>
                <span>操作人 ID</span>
                <input
                  value={actorMemberId}
                  placeholder="发起查看的成员 UUID"
                  onChange={(e) => {
                    setActorMemberId(e.target.value);
                    setPage(1);
                  }}
                />
              </label>
            </div>

            {state.kind === "error" ? <p className={styles.errorBanner}>{state.message}</p> : null}
            {state.kind === "loading" ? (
              <div className={styles.loading}>加载中…</div>
            ) : state.kind === "ready" ? (
              <>
                <Table columns={columns} rows={state.rows} rowKey={(r) => r.id} emptyMessage="没有符合条件的审计记录" />
                <Pagination page={page} pageSize={pageSize} total={state.total} onPageChange={setPage} />
              </>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
