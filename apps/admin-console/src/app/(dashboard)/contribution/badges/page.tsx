"use client";

// 荣誉徽章 —— 《任务卡》T22 交付物。全体可见（《接口》§3.6 行5 `GET /badges`
// 权限"全体可见"），不做角色分支，与个人曲线/排行榜的权限敏感形成对比
// （frontend-logic-design 一致性矩阵：同一模块内不同子页面权限档不同是预期
// 设计，不是不一致——已在 ContributionTabs 头部注释登记）。
import { useEffect, useState } from "react";
import { Badge } from "@mediahub/ui-desktop";
import { ContributionTabs } from "../ContributionTabs";
import styles from "../contribution.module.css";
import pageStyles from "./badges.module.css";

interface BadgeItem {
  id: string;
  name: string;
  criteria: string | null;
}

interface MemberBadgeItem {
  id: string;
  memberId: string;
  badgeId: string;
  badgeName: string;
  memberName: string;
  awardedAt: string;
}

export default function BadgesPage(): React.ReactElement {
  const [badges, setBadges] = useState<BadgeItem[] | null>(null);
  const [memberBadges, setMemberBadges] = useState<MemberBadgeItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/badges")
      .then(async (res) => {
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setError(body.error?.message ?? "加载失败");
          return;
        }
        setBadges(body.data ?? []);
        setMemberBadges(body.memberBadges ?? []);
      })
      .catch(() => {
        if (!cancelled) setError("系统开小差了，请稍后再试");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>贡献度</h1>
        <p className={styles.subtitle}>个人贡献曲线、部门排行榜、荣誉徽章、权重配置</p>
      </div>

      <ContributionTabs />

      <section className={styles.card}>
        {error ? <p className={styles.errorBanner}>{error}</p> : null}
        {!error && badges === null ? <div className={styles.loading}>加载中…</div> : null}

        {!error && badges !== null ? (
          badges.length === 0 ? (
            <p className={styles.subtitle}>暂无徽章</p>
          ) : (
            <div className={pageStyles.grid}>
              {badges.map((badge) => {
                const winners = memberBadges.filter((mb) => mb.badgeId === badge.id);
                return (
                  <div key={badge.id} className={pageStyles.badgeCard}>
                    <h2 className={pageStyles.badgeName}>{badge.name}</h2>
                    {badge.criteria ? <p className={pageStyles.badgeCriteria}>{badge.criteria}</p> : null}
                    <div className={pageStyles.winners}>
                      {winners.length === 0 ? (
                        <span className={pageStyles.noWinner}>暂无获得者</span>
                      ) : (
                        winners.map((w) => (
                          <Badge key={w.id} tone="success">
                            {w.memberName}
                          </Badge>
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : null}
      </section>
    </div>
  );
}
