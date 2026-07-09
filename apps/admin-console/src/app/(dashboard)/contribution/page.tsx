"use client";

// 个人贡献曲线 —— 《任务卡》T22 交付物，`/contribution` 默认落点。
//
// 设计判断（frontend-logic-design L0 概览 + ui-ux-pro-max Charts 判据）：
// 默认页面选"个人曲线"而非"排行榜"——PRD §4.6"可见性：干事只看自己的贡献"，
// 全员（含干事）打开贡献度模块第一眼看到的必须是自己能看的内容，不能让干事
// 首屏先撞见一个自己看不全的排行榜（那样等于把权限边界暴露成体验缺陷）。
//
// 权限口子复用（任务卡硬约束"不得前端另开权限口子"）：本页固定只请求
// `memberId` 为空（即"查自己"），不提供"查他人"的 UI 入口——`GET
// /contribution/ledger` 真实后端权限判据是 `SELF|DH+`（《接口》§3.6 行1），
// 前端不做"部长可以在这页选择查看他人"的额外功能，即使部长有权限也不在
// 本页开这个口子（如需查他人交给后续任务的成员详情页承载，不在本任务范围内
// 臆造），避免前端功能面比后端权限模型更宽从而制造新的越权入口。
import { useEffect, useState } from "react";
import { LineChart, Badge } from "@mediahub/ui-desktop";
import { ContributionTabs } from "./ContributionTabs";
import { sourceTypeLabelOf, type MockContributionLedgerEntry } from "../../../lib/mock-contribution-data";
import styles from "./contribution.module.css";
import pageStyles from "./curve.module.css";

function formatDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export default function ContributionCurvePage(): React.ReactElement {
  const [entries, setEntries] = useState<MockContributionLedgerEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/contribution/ledger")
      .then(async (res) => {
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setError(body.error?.message ?? "加载失败");
          return;
        }
        setEntries(body.data ?? []);
      })
      .catch(() => {
        if (!cancelled) setError("系统开小差了，请稍后再试");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const points =
    entries?.map((e) => ({
      label: formatDate(e.createdAt),
      value: e.isNegative ? -e.weightedScore : e.weightedScore,
    })) ?? [];

  const totalScore = entries?.reduce((sum, e) => sum + (e.isNegative ? -e.weightedScore : e.weightedScore), 0) ?? 0;

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>贡献度</h1>
        <p className={styles.subtitle}>个人贡献曲线、部门排行榜、荣誉徽章、权重配置</p>
      </div>

      <ContributionTabs />

      <section className={styles.card}>
        <div className={pageStyles.summaryRow}>
          <div>
            <p className={pageStyles.summaryLabel}>累计加权贡献分</p>
            <p className={pageStyles.summaryValue}>{totalScore}</p>
          </div>
        </div>

        {error ? <p className={styles.errorBanner}>{error}</p> : null}

        {!error && entries === null ? (
          <div className={styles.loading}>加载中…</div>
        ) : null}

        {!error && entries !== null ? (
          <>
            <LineChart title="个人贡献曲线" points={points} unit="分" emptyMessage="还没有贡献记录，完成任务后会在这里看到变化趋势" />

            <h2 className={pageStyles.listTitle}>明细流水</h2>
            {entries.length === 0 ? (
              <p className={styles.subtitle}>暂无流水记录</p>
            ) : (
              <ul className={pageStyles.list}>
                {entries
                  .slice()
                  .reverse()
                  .map((entry) => (
                    <li key={entry.id} className={pageStyles.listItem}>
                      <div className={pageStyles.listItemMain}>
                        <span className={pageStyles.listItemSource}>{sourceTypeLabelOf(entry.sourceType)}</span>
                        <span className={pageStyles.listItemDate}>{formatDate(entry.createdAt)}</span>
                      </div>
                      <Badge tone={entry.isNegative ? "danger" : "success"}>
                        {entry.isNegative ? "−" : "+"}
                        {entry.weightedScore} 分
                      </Badge>
                    </li>
                  ))}
              </ul>
            )}
          </>
        ) : null}
      </section>
    </div>
  );
}
