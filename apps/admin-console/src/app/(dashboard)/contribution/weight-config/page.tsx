"use client";

// 贡献度权重配置 —— 《任务卡》T22 交付物，权限门槛 `+SA`。
//
// 正常流程（任务卡 step 3）：①系统管理员登录→②进入权重配置→③调整"质量"权重
// →④保存生效→⑤查看新记录带 `effectiveFrom`。
// 边界场景（任务卡 step 4）：干事账号访问本页→403 拦截并提示"需要系统管理员权限"。
//
// 权限口子复用（硬约束）：403 判定完全由后端（mock BFF `GET
// /contribution/weight-config` 返回 403 `FORBIDDEN_ROLE`）决定，本页收到
// 403 响应后才渲染拦截态，不在前端本地根据 `session.isSystemAdmin` 提前拦截
// ——避免出现"前端判断和后端判断两份逻辑，将来不同步"的口子（同任务卡对
// "干事视角只能看自己"要求的"不得前端另开权限口子"同一红线延伸到本页）。
import { useEffect, useState } from "react";
import { Button } from "@mediahub/ui-desktop";
import { ContributionTabs } from "../ContributionTabs";
import {
  weightDimensionLabelOf,
  type MockContributionWeightConfig,
  type MockContributionWeightDimension,
} from "../../../../lib/mock-contribution-data";
import styles from "../contribution.module.css";
import pageStyles from "./weight-config.module.css";

const DIMENSIONS: MockContributionWeightDimension[] = ["difficulty", "quality", "timeliness", "role"];

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

type LoadState =
  | { kind: "loading" }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; rows: MockContributionWeightConfig[] };

export default function WeightConfigPage(): React.ReactElement {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [editDimension, setEditDimension] = useState<MockContributionWeightDimension>("quality");
  const [editValue, setEditValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  async function load(): Promise<void> {
    const res = await fetch("/api/contribution/weight-config");
    const body = await res.json();
    if (res.status === 403) {
      setState({ kind: "forbidden", message: body.error?.message ?? "需要系统管理员权限" });
      return;
    }
    if (!res.ok) {
      setState({ kind: "error", message: body.error?.message ?? "加载失败" });
      return;
    }
    setState({ kind: "ready", rows: body.data ?? [] });
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleSave(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setSaveError(null);
    setSaveMessage(null);

    const numeric = Number(editValue);
    if (editValue.trim() === "" || Number.isNaN(numeric)) {
      setSaveError("权重值必须是数字，填一下再保存");
      return;
    }
    if (numeric < 0 || numeric > 1) {
      setSaveError("权重值建议在 0～1 之间，检查一下");
      return;
    }

    setSaving(true);
    const effectiveFrom = new Date().toISOString();
    const res = await fetch(`/api/contribution/weight-config/${editDimension}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ weightValue: numeric, effectiveFrom }),
    });
    const body = await res.json();
    setSaving(false);
    if (!res.ok) {
      setSaveError(body.error?.message ?? "保存失败");
      return;
    }
    setSaveMessage(
      `${weightDimensionLabelOf(editDimension)}权重已更新为 ${numeric}，生效时间 ${formatDateTime(body.weightConfig.effectiveFrom)}`,
    );
    setEditValue("");
    void load();
  }

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>贡献度</h1>
        <p className={styles.subtitle}>个人贡献曲线、部门排行榜、荣誉徽章、权重配置</p>
      </div>

      <ContributionTabs />

      <section className={styles.card}>
        {state.kind === "loading" ? <div className={styles.loading}>加载中…</div> : null}

        {state.kind === "forbidden" ? (
          <div className={styles.forbidden} role="alert">
            <p className={styles.forbiddenTitle}>{state.message}</p>
            <p className={styles.subtitle}>权重配置涉及全体成员的贡献度计算规则，只有系统管理员能调整</p>
          </div>
        ) : null}

        {state.kind === "error" ? <p className={styles.errorBanner}>{state.message}</p> : null}

        {state.kind === "ready" ? (
          <>
            <form className={pageStyles.form} onSubmit={handleSave}>
              <div className={pageStyles.field}>
                <label htmlFor="dimension" className={pageStyles.label}>
                  权重维度
                </label>
                <select
                  id="dimension"
                  className={pageStyles.select}
                  value={editDimension}
                  onChange={(e) => {
                    setEditDimension(e.target.value as MockContributionWeightDimension);
                    setSaveError(null);
                    setSaveMessage(null);
                  }}
                >
                  {DIMENSIONS.map((dim) => (
                    <option key={dim} value={dim}>
                      {weightDimensionLabelOf(dim)}
                    </option>
                  ))}
                </select>
              </div>
              <div className={pageStyles.field}>
                <label htmlFor="weightValue" className={pageStyles.label}>
                  新权重值（0～1）
                </label>
                <input
                  id="weightValue"
                  className={pageStyles.input}
                  type="number"
                  step="0.05"
                  min="0"
                  max="1"
                  value={editValue}
                  onChange={(e) => {
                    setEditValue(e.target.value);
                    setSaveError(null);
                  }}
                  placeholder="例如 0.35"
                />
              </div>
              {saveError ? (
                <p className={styles.errorBanner} role="alert">
                  {saveError}
                </p>
              ) : null}
              {saveMessage ? <p className={styles.messageBanner}>{saveMessage}</p> : null}
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? "保存中…" : "保存生效"}
              </Button>
            </form>

            <h2 className={pageStyles.historyTitle}>历史记录</h2>
            {state.rows.length === 0 ? (
              <p className={styles.subtitle}>暂无权重记录</p>
            ) : (
              <table className={pageStyles.table}>
                <thead>
                  <tr>
                    <th>维度</th>
                    <th>权重值</th>
                    <th>生效时间</th>
                  </tr>
                </thead>
                <tbody>
                  {state.rows.map((row) => (
                    <tr key={row.id}>
                      <td>{weightDimensionLabelOf(row.dimension)}</td>
                      <td>{row.weightValue}</td>
                      <td>{formatDateTime(row.effectiveFrom)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        ) : null}
      </section>
    </div>
  );
}
