"use client";

// 数据看板总览页 —— 《任务卡》T27 交付物，权限门槛 `DH+`。
//
// 设计诊断（frontend-logic-design + ui-ux-pro-max，任务卡 step 1 强制项，
// "诊断看板异常预警的视觉优先级：逾期/待派发/待审核应最先被看到"）：
//
// 信息深度审计（L0 概览层）：
// - 异常预警三张 `StatCard` 放在页面最顶部、筛选控件下方第一屏（不需要滚动
//   即可见），`tone='danger'`（逾期）/`tone='warning'`（待派发/待审核）——
//   与下方"任务总览"等中性统计卡视觉区分，符合"最先被看到"的诊断要求。
// - 三张异常卡均可点击（L0→L2 直接跳转 `/tasks?status=X`），呼应任务卡正常
//   流程 step②③"看板看到异常预警红色标记→点击跳转对应任务列表"；其余统计
//   图表（任务总览/人员负载/项目进度/设备使用/贡献排行）不可点击——一致性
//   矩阵：只有"异常预警"这一类卡片具备跳转语义，其余聚合图表是纯展示，不
//   伪造看似可点击的交互（ui-ux-pro-max Interaction 反模式："看起来能点但
//   什么都不做的控件"比没有控件更差）。
//
// 只读边界（任务卡 T27 硬约束，逐字）："数据看板页面为只读聚合展示，禁止在
// 本页面新增任何写业务数据的表单/按钮"——本页面全程无 `<form>`、无 POST/PATCH
// 请求，仅 `GET /api/dashboard/overview`，与 `weight-config/page.tsx`（T22，
// 唯一带写表单的兄弟页面）形成对照，确认本页刻意不引入同类交互。
//
// 权限口子复用（同 `weight-config/page.tsx` 既有硬约束）：403 判定完全由
// mock BFF（`GET /api/dashboard/overview` 返回 403 `FORBIDDEN_ROLE`）决定，
// 本页收到 403 响应后才渲染拦截态，不在前端本地按 `session.baseRole` 提前拦截。
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { BarChart, StatCard } from "@mediahub/ui-desktop";
import { TASK_STATUS_LABEL, type TaskStatus } from "../../../lib/mock-task-types";
import { EQUIPMENT_STATUS_LABEL, type EquipmentStatus } from "../../../lib/mock-equipment-types";
import styles from "./dashboard.module.css";

type DashboardRange = "week" | "month" | "semester";

const RANGE_OPTIONS: { value: DashboardRange; label: string }[] = [
  { value: "week", label: "本周" },
  { value: "month", label: "本月" },
  { value: "semester", label: "本学期" },
];

interface DashboardOverviewData {
  range: DashboardRange;
  taskOverview: Record<TaskStatus, number>;
  memberWorkload: Array<{ memberId: string; memberName: string; activeTaskCount: number }>;
  projectProgress: Array<{ projectId: string; name: string; status: string; completedRatio: number }>;
  equipmentUsage: Record<EquipmentStatus, number>;
  contributionLeaderboard: Array<{ memberId: string; memberName: string; totalScore: number }>;
  anomalies: {
    overdueCount: number;
    pendingDispatchCount: number;
    pendingReviewCount: number;
  };
}

type LoadState =
  | { kind: "loading" }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: DashboardOverviewData };

export default function DashboardOverviewPage(): React.ReactElement {
  const router = useRouter();
  const [range, setRange] = useState<DashboardRange>("week");
  const [state, setState] = useState<LoadState>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    fetch(`/api/dashboard/overview?range=${range}`)
      .then(async (res) => {
        const body = await res.json();
        if (cancelled) return;
        if (res.status === 403) {
          setState({ kind: "forbidden", message: body.error?.message ?? "这个页面只有部长以上能看" });
          return;
        }
        if (!res.ok) {
          setState({ kind: "error", message: body.error?.message ?? "加载失败" });
          return;
        }
        setState({ kind: "ready", data: body.data });
      })
      .catch(() => {
        if (!cancelled) setState({ kind: "error", message: "网络开小差了，请稍后再试" });
      });
    return () => {
      cancelled = true;
    };
  }, [range]);

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>数据看板</h1>
          <p className={styles.subtitle}>任务总览、人员负载、项目进度、设备使用、贡献排行与异常预警</p>
        </div>
        <div className={styles.rangeTabs} role="tablist" aria-label="时间维度">
          {RANGE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="tab"
              aria-selected={range === opt.value}
              className={range === opt.value ? `${styles.rangeTab} ${styles.rangeTabActive}` : styles.rangeTab}
              onClick={() => setRange(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {state.kind === "loading" ? <div className={styles.loading}>加载中…</div> : null}

      {state.kind === "forbidden" ? (
        <div className={styles.forbidden} role="alert">
          <p className={styles.forbiddenTitle}>{state.message}</p>
          <p className={styles.subtitle}>数据看板涉及全中心的任务/人员/设备聚合数据，只有部长以上能查看</p>
        </div>
      ) : null}

      {state.kind === "error" ? <p className={styles.errorBanner}>{state.message}</p> : null}

      {state.kind === "ready" ? (
        <>
          <section className={styles.anomalySection}>
            <h2 className={styles.cardTitle}>异常预警</h2>
            <div className={styles.anomalyRow}>
              <StatCard
                label="逾期未交付"
                value={state.data.anomalies.overdueCount}
                tone="danger"
                hint="点击查看逾期任务"
                onClick={() => router.push("/tasks?status=accepted_in_progress")}
              />
              <StatCard
                label="待派发"
                value={state.data.anomalies.pendingDispatchCount}
                tone="warning"
                hint="点击查看待派发任务"
                onClick={() => router.push("/tasks?status=pending_dispatch")}
              />
              <StatCard
                label="待审核"
                value={state.data.anomalies.pendingReviewCount}
                tone="warning"
                hint="点击查看待审核任务"
                onClick={() => router.push("/tasks?status=pending_review")}
              />
            </div>
          </section>

          <div className={styles.grid2}>
            <section className={styles.card}>
              <h2 className={styles.cardTitle}>任务总览</h2>
              <BarChart
                title="任务状态分布"
                items={(Object.keys(state.data.taskOverview) as TaskStatus[])
                  .filter((s) => state.data.taskOverview[s] > 0)
                  .map((s) => ({
                    label: TASK_STATUS_LABEL[s],
                    value: state.data.taskOverview[s],
                    tone: s === "pending_dispatch" || s === "pending_review" ? "warning" : "neutral",
                  }))}
                emptyMessage="本时间维度暂无任务数据"
              />
            </section>

            <section className={styles.card}>
              <h2 className={styles.cardTitle}>设备使用</h2>
              <BarChart
                title="设备状态分布"
                items={(Object.keys(state.data.equipmentUsage) as EquipmentStatus[])
                  .filter((s) => state.data.equipmentUsage[s] > 0)
                  .map((s) => ({
                    label: EQUIPMENT_STATUS_LABEL[s],
                    value: state.data.equipmentUsage[s],
                    tone: s === "maintenance" ? "danger" : "neutral",
                  }))}
                emptyMessage="暂无设备数据"
              />
            </section>

            <section className={styles.card}>
              <h2 className={styles.cardTitle}>人员负载热力</h2>
              <BarChart
                title="成员当前活跃任务数"
                items={state.data.memberWorkload.map((m) => ({
                  label: m.memberName,
                  value: m.activeTaskCount,
                  tone: m.activeTaskCount >= 5 ? "warning" : "info",
                }))}
                unit=" 项"
                emptyMessage="暂无人员负载数据"
              />
            </section>

            <section className={styles.card}>
              <h2 className={styles.cardTitle}>贡献排行</h2>
              {state.data.contributionLeaderboard.length === 0 ? (
                <p className={styles.subtitle}>暂无贡献度数据</p>
              ) : (
                <ol className={styles.rankList}>
                  {state.data.contributionLeaderboard.map((row, idx) => (
                    <li key={row.memberId} className={styles.rankRow}>
                      <span>
                        <span className={styles.rankIndex}>{idx + 1}</span>
                        {row.memberName}
                      </span>
                      <span className={styles.rankScore}>{row.totalScore.toFixed(1)} 分</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>

          <section className={styles.card}>
            <h2 className={styles.cardTitle}>项目进度</h2>
            <BarChart
              title="项目完成占比"
              unit="%"
              items={state.data.projectProgress.map((p) => ({
                label: p.name,
                value: Math.round(p.completedRatio * 100),
                tone: p.status === "closed" ? "neutral" : "info",
              }))}
              emptyMessage="暂无项目数据"
            />
          </section>
        </>
      ) : null}
    </div>
  );
}
