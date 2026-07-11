"use client";

// 部门排行榜 —— 《任务卡》T22 交付物。
//
// ★ 2026-07-10 返修（fanout/contribution 收口）：本页原先渲染的是旧
// mock BFF 自造的 `{view: "rank_masked"|"self_only"}` 分级 shape（脱敏/
// 干事-部长两套视图完全由前端自己拼的字段决定）。真实后端
// `contribution.service.ts#getLeaderboard()`（120-123 行）已经在查询层
// 做完二级判断，直接返回 `{data: [{rank, memberId, totalScore?}]}`——
// DH+ 拿到的每行带 `totalScore`，非 DH+（干事）拿到的每行**没有**
// `totalScore` 字段，也没有 `view` 字段。旧 shape 与真后端不匹配 → 页面
// 两个分支条件都命不中 → 空白。
//
// 红线复述（R9"前端不自造脱敏，只忠实渲染后端"）：本页现在只按 `data`
// 数组本身渲染——某行有没有 `totalScore` 完全由后端决定，前端不判断
// 当前登录者是谁、是不是部长，也不去猜"这一行是不是我自己"（真后端目前
// 没有下发 `isSelf`/`memberName` 字段，前端不得为了好看而编造）。
// `totalScore` 缺失时该行分数列显示"—"，这不是前端脱敏判断，只是
// "字段不存在就没有可显示的值"的忠实渲染。
//
// 成员姓名缺口：真后端响应体只有 `memberId`，没有 `memberName`（对比旧
// mock 会带姓名）。本页不跨模块臆造一个成员姓名查询去拼接——那不在
// 本次接线任务范围内（真后端 `GET /contribution/leaderboard` 本身没有
// 关联查询成员表返回姓名），直接显示 `memberId` 忠实反映当前后端能力，
// 已登记为后端缺口（见任务收尾汇报）。
import { useEffect, useState } from "react";
import { Table, type TableColumn } from "@mediahub/ui-desktop";
import { ContributionTabs } from "../ContributionTabs";
import styles from "../contribution.module.css";
import pageStyles from "./leaderboard.module.css";

interface LeaderboardRow {
  rank: number;
  memberId: string;
  totalScore?: number;
}

interface LeaderboardResponse {
  data: LeaderboardRow[];
}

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

  const columns: TableColumn<LeaderboardRow>[] = [
    { key: "rank", header: "名次", width: "80px", render: (row) => `第 ${row.rank} 名` },
    { key: "memberId", header: "成员", render: (row) => row.memberId },
    {
      key: "totalScore",
      header: "加权贡献分",
      render: (row) =>
        typeof row.totalScore === "number" ? `${row.totalScore} 分` : <span className={pageStyles.masked}>—</span>,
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

        {!error && result !== null ? (
          <>
            <p className={pageStyles.hint}>部门排行榜 · 具体分数是否显示由权限决定，未显示分数的行为"—"</p>
            <Table columns={columns} rows={result.data} rowKey={(row) => row.memberId} emptyMessage="暂无排行数据" />
          </>
        ) : null}
      </section>
    </div>
  );
}
