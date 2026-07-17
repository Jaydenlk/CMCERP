"use client";

// 隐私自查 —— D1-PRIVACY 交付物（docs/12 §7.3，`GET /privacy/audit-self-check`
// 权限 `SELF`，任意已登录成员均可访问）。
//
// 设计判断（同 T22 贡献度默认落点原则）：`/privacy` 默认落点选本页而非"审计
// 日志"——后者需要 `DH+|+SA`，干事打开数据与隐私模块第一眼应看到自己能看的
// 内容"谁在什么时候查看过我的数据"，不能让干事首屏先撞见一个自己看不了的
// 审计日志表格。
//
// 判据（《接口》§3.12 行4）：真实后端保证返回的每条记录都带 `justification`
// （越权查看必须登记理由），本页原样展示 `justification`，不做"缺失时留空"
// 的兜底——若后端出现缺失会直接抛错（见 `privacy.service.ts
// getAuditSelfCheck()`），前端如实展示该错误而非吞掉。
import { useEffect, useState } from "react";
import { Badge, Table, type TableColumn } from "@mediahub/ui-desktop";
import { AUDIT_ACTION_TYPE_LABEL, AUDIT_ACTION_TYPE_TONE, formatDateTime, type AuditLog } from "../../../lib/privacy-types";
import { PrivacyTabs } from "./PrivacyTabs";
import styles from "./privacy.module.css";

type LoadState = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; rows: AuditLog[] };

export default function AuditSelfCheckPage(): React.ReactElement {
  const [state, setState] = useState<LoadState>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    fetch("/api/privacy/audit-self-check")
      .then(async (res) => {
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setState({ kind: "error", message: body.error?.message ?? "加载失败" });
          return;
        }
        setState({ kind: "ready", rows: Array.isArray(body) ? body : [] });
      })
      .catch(() => {
        if (!cancelled) setState({ kind: "error", message: "系统开小差了，请稍后再试" });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const columns: TableColumn<AuditLog>[] = [
    {
      key: "actionType",
      header: "动作",
      width: "120px",
      render: (r) => <Badge tone={AUDIT_ACTION_TYPE_TONE[r.actionType]}>{AUDIT_ACTION_TYPE_LABEL[r.actionType]}</Badge>,
    },
    { key: "targetEntityType", header: "涉及对象", width: "120px", render: (r) => r.targetEntityType },
    { key: "justification", header: "查看理由", render: (r) => <span className={styles.justificationCell}>{r.justification}</span> },
    { key: "createdAt", header: "发生时间", width: "150px", render: (r) => formatDateTime(r.createdAt) },
  ];

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>数据与隐私</h1>
        <p className={styles.subtitle}>谁在什么时候查看过我的数据 · 每条越权查看记录都必须附带查看理由</p>
      </div>

      <PrivacyTabs />

      <section className={styles.card}>
        {state.kind === "loading" ? <div className={styles.loading}>加载中…</div> : null}
        {state.kind === "error" ? <p className={styles.errorBanner}>{state.message}</p> : null}
        {state.kind === "ready" ? (
          <Table columns={columns} rows={state.rows} rowKey={(r) => r.id} emptyMessage="还没有人越权查看过你的数据" />
        ) : null}
      </section>
    </div>
  );
}
