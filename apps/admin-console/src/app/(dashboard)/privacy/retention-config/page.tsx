"use client";

// 留存配置 —— D1-PRIVACY 交付物（docs/12 §7.3"留存规则配置表单"，`GET/PATCH
// /privacy/retention-config` 权限 `+SA`）。
//
// 设计判断：三个数据类别是闭集（《数据模型》§14.2），不提供"新增类别"入口
// ——后端 `updateRetentionConfig()` 对类别名做白名单校验，前端也只渲染这
// 三张卡片，不臆造第四个类别。首次访问若某类别尚未 seed（`retentionConfigRepo`
// 无记录），`GET` 返回的数组会缺该项；本页对缺失类别展示"尚未配置，保存后
// 生效"的占位卡（不是隐藏，同 ui-ux-pro-max empty-nav-state 判据），提交
// `PATCH` 时后端会按 `findOne` 未命中分支自动 `create()` 新记录。
import { useEffect, useState } from "react";
import { Button } from "@mediahub/ui-desktop";
import {
  CLEANUP_ACTION_LABEL,
  DATA_RETENTION_CATEGORIES,
  DATA_RETENTION_CATEGORY_HINT,
  DATA_RETENTION_CATEGORY_LABEL,
  formatDateTime,
  type DataRetentionCategory,
  type DataRetentionCleanupAction,
  type DataRetentionConfig,
} from "../../../../lib/privacy-types";
import { PrivacyTabs } from "../PrivacyTabs";
import styles from "../privacy.module.css";

type LoadState =
  | { kind: "loading" }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; configs: Map<DataRetentionCategory, DataRetentionConfig> };

interface Draft {
  retentionDays: number;
  cleanupAction: DataRetentionCleanupAction;
}

export default function RetentionConfigPage(): React.ReactElement {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [drafts, setDrafts] = useState<Record<DataRetentionCategory, Draft>>({
    timetable: { retentionDays: 90, cleanupAction: "anonymize" },
    conversation_record: { retentionDays: 180, cleanupAction: "anonymize" },
    business_record_archive: { retentionDays: 365, cleanupAction: "archive_only" },
  });
  const [saving, setSaving] = useState<DataRetentionCategory | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string; category: DataRetentionCategory } | null>(null);

  async function load(): Promise<void> {
    setState({ kind: "loading" });
    const res = await fetch("/api/privacy/retention-config");
    const body = await res.json();
    if (res.status === 403) {
      setState({ kind: "forbidden", message: body.error?.message ?? "只有系统管理员可以配置数据留存策略" });
      return;
    }
    if (!res.ok) {
      setState({ kind: "error", message: body.error?.message ?? "加载失败" });
      return;
    }
    const rows: DataRetentionConfig[] = Array.isArray(body) ? body : [];
    const map = new Map(rows.map((r) => [r.dataCategory, r]));
    setState({ kind: "ready", configs: map });
    setDrafts((prev) => {
      const next = { ...prev };
      for (const row of rows) {
        next[row.dataCategory] = { retentionDays: row.retentionDays, cleanupAction: row.cleanupAction };
      }
      return next;
    });
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleSave(category: DataRetentionCategory): Promise<void> {
    setSaving(category);
    setMessage(null);
    const draft = drafts[category];
    const res = await fetch(`/api/privacy/retention-config/${category}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(draft),
    });
    const body = await res.json();
    setSaving(null);
    if (!res.ok) {
      setMessage({ tone: "error", text: body.error?.message ?? "保存失败", category });
      return;
    }
    setMessage({ tone: "success", text: "留存规则已更新", category });
    void load();
  }

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>数据与隐私</h1>
        <p className={styles.subtitle}>数据留存与清理策略配置 · 仅系统管理员可见可改</p>
      </div>

      <PrivacyTabs />

      <section className={styles.card}>
        {state.kind === "forbidden" ? (
          <div className={styles.forbidden} role="alert">
            <p className={styles.forbiddenTitle}>{state.message}</p>
          </div>
        ) : state.kind === "loading" ? (
          <div className={styles.loading}>加载中…</div>
        ) : state.kind === "error" ? (
          <p className={styles.errorBanner}>{state.message}</p>
        ) : (
          <div className={styles.retentionGrid}>
            {DATA_RETENTION_CATEGORIES.map((category) => {
              const existing = state.configs.get(category);
              const draft = drafts[category];
              return (
                <div key={category} className={styles.retentionCard}>
                  <div className={styles.retentionCardHeader}>
                    <h2 className={styles.retentionCardTitle}>{DATA_RETENTION_CATEGORY_LABEL[category]}</h2>
                    <span className={styles.staticValue}>{existing ? `更新于 ${formatDateTime(existing.updatedAt)}` : "尚未配置，保存后生效"}</span>
                  </div>
                  <p className={styles.retentionCardHint}>{DATA_RETENTION_CATEGORY_HINT[category]}</p>

                  <div className={styles.retentionForm}>
                    <label className={styles.filterField}>
                      <span>留存天数</span>
                      <input
                        type="number"
                        min={0}
                        value={draft.retentionDays}
                        onChange={(e) =>
                          setDrafts((prev) => ({ ...prev, [category]: { ...prev[category], retentionDays: Number(e.target.value) } }))
                        }
                      />
                    </label>
                    <label className={styles.filterField}>
                      <span>到期动作</span>
                      <select
                        value={draft.cleanupAction}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [category]: { ...prev[category], cleanupAction: e.target.value as DataRetentionCleanupAction },
                          }))
                        }
                      >
                        {(Object.keys(CLEANUP_ACTION_LABEL) as DataRetentionCleanupAction[]).map((a) => (
                          <option key={a} value={a}>
                            {CLEANUP_ACTION_LABEL[a]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Button variant="primary" disabled={saving === category} onClick={() => void handleSave(category)}>
                      {saving === category ? "保存中…" : "保存"}
                    </Button>
                  </div>

                  {message && message.category === category ? (
                    <div className={styles.messageBanner} data-tone={message.tone} role="status">
                      {message.text}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
