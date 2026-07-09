"use client";

// 部门排行榜 —— 《任务卡》T22 交付物。
//
// ★ 排行榜脱敏 = 角色分级（2026-07-09 用户拍板，非卡片默认"仅排名脱敏"，
// 详见 `mock-contribution-service.ts` `getLeaderboard()` 头部注释的完整口径
// 与"待 MT-T20b 后端对齐"披露）：
//   - 部长及以上（DH+）：看到完整排行榜，仅排名脱敏——全部名次可见，
//     但只有自己那一行显示具体分数，他人分数显示"—"。
//   - 干事（ST）：完全看不到排行榜列表，只看到"我自己"这一张卡片
//     （名次+本人分数），不渲染任何他人信息，哪怕是脱敏后的名次。
//
// 权限口子复用（硬约束"不得前端另开权限口子"）：本页不做"前端按钮切换查看
// 模式"，UI 分支完全由后端（mock BFF）响应体的 `view` 字段决定——前端只是
// "画后端告诉它能看到的东西"，不自行判断当前用户角色后决定隐藏/显示字段
// （那样等于前端自己维护一份权限逻辑副本，任务卡红线明确禁止）。
import { useEffect, useState } from "react";
import { Badge, Table, type TableColumn } from "@mediahub/ui-desktop";
import { ContributionTabs } from "../ContributionTabs";
import styles from "../contribution.module.css";
import pageStyles from "./leaderboard.module.css";

type LeaderboardResponse =
  | { view: "rank_masked"; data: { rank: number; memberId: string; memberName: string; totalScore: number | null; isSelf: boolean }[] }
  | { view: "self_only"; self: { rank: number; memberId: string; memberName: string; totalScore: number; isSelf: true } | null };

export default function LeaderboardPage(): React.ReactElement {
  const [result, setResult] = useState<LeaderboardResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/contribution/leaderboard")
      .then(async (res) => {
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setError(body.error?.message ?? "加载失败");
          return;
        }
        setResult(body);
      })
      .catch(() => {
        if (!cancelled) setError("系统开小差了，请稍后再试");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const columns: TableColumn<{ rank: number; memberId: string; memberName: string; totalScore: number | null; isSelf: boolean }>[] = [
    { key: "rank", header: "名次", width: "80px", render: (row) => `第 ${row.rank} 名` },
    {
      key: "memberName",
      header: "成员",
      render: (row) => (
        <span>
          {row.memberName}
          {row.isSelf ? <Badge tone="info">我</Badge> : null}
        </span>
      ),
    },
    {
      key: "totalScore",
      header: "加权贡献分",
      render: (row) => (row.totalScore === null ? <span className={pageStyles.masked}>— 已脱敏</span> : `${row.totalScore} 分`),
    },
  ];

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>贡献度</h1>
        <p className={styles.subtitle}>个人贡献曲线、部门排行榜、荣誉徽章、权重配置</p>
      </div>

      <ContributionTabs />

      <section className={styles.card}>
        {error ? <p className={styles.errorBanner}>{error}</p> : null}
        {!error && result === null ? <div className={styles.loading}>加载中…</div> : null}

        {!error && result?.view === "rank_masked" ? (
          <>
            <p className={pageStyles.hint}>部门排行榜 · 仅排名脱敏——你可以看到全部名次和自己的分数，其他人的具体分数不显示</p>
            <Table columns={columns} rows={result.data} rowKey={(row) => row.memberId} emptyMessage="暂无排行数据" />
          </>
        ) : null}

        {!error && result?.view === "self_only" ? (
          <>
            <p className={pageStyles.hint}>干事视角只能看到自己的贡献，看不到部门排行榜（需要部长及以上权限）</p>
            {result.self ? (
              <div className={pageStyles.selfCard}>
                <p className={pageStyles.selfRank}>第 {result.self.rank} 名</p>
                <p className={pageStyles.selfScore}>{result.self.totalScore} 分</p>
                <p className={pageStyles.selfHint}>本学期加权贡献分</p>
              </div>
            ) : (
              <p className={styles.subtitle}>还没有贡献记录，暂时排不上名次</p>
            )}
          </>
        ) : null}
      </section>
    </div>
  );
}
