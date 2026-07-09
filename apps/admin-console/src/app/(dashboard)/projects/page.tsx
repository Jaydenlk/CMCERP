"use client";

// 项目看板 —— 《任务卡》T21 交付物："任务集/设备预留/进度总览"三类信息聚合。
//
// 设计诊断（frontend-logic-design MECE + ui-ux-pro-max `data-density`）：
// 一张项目卡片天然承载三个互斥的信息子域——任务集（这个项目在做什么）、设备预留
// （占用了哪些资源）、进度总览（做到哪一步了）——三者维度不同（内容 vs 资源 vs
// 时间进度），不会互相包含，符合互斥性检查；卡片内部用分隔线+小标题区隔三段，
// 而非塞进同一段文字（穷尽性检查：三段信息覆盖任务卡逐字要求的三类，无遗漏）。
// 本页保持 L0 概览层：卡片本身不提供"编辑项目"等管理操作，任务集里的每个任务
// 是一个可点击 chip，点击跳转任务详情页（复用 T14 `/tasks/:id`，L0→L1 统一
// 走"跳转详情"路径，与任务列表页 `onRowClick` 行为语义一致，frontend-logic-design
// 一致性矩阵：所有"任务"类可点击元素的下钻方式全部一致，不搞一半跳页一半弹窗）。
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@mediahub/ui-desktop";
import { PROJECT_DEPARTMENT_LABEL, PROJECT_STATUS_LABEL } from "../../../lib/mock-project-data";
import { TASK_STATUS_LABEL, type TaskStatus } from "../../../lib/mock-task-types";
import styles from "./projects.module.css";

interface ProjectBoardItem {
  project: {
    id: string;
    name: string;
    goal?: string;
    department: "photo" | "video" | "joint";
    status: "active" | "closed" | "archived";
    startAt: string;
    endAt: string;
  };
  memberCount: number;
  tasks: Array<{ id: string; taskNo: string; title: string; status: TaskStatus }>;
  equipment: Array<{ id: string; assetNo: string; name: string; categoryId: string }>;
  progress: {
    totalTasks: number;
    completedTasks: number;
    inProgressTasks: number;
    pendingTasks: number;
    completionRate: number;
  };
}

const PROJECT_STATUS_TONE: Record<ProjectBoardItem["project"]["status"], "neutral" | "info" | "success"> = {
  active: "info",
  closed: "success",
  archived: "neutral",
};

export default function ProjectsBoardPage(): React.ReactElement {
  const router = useRouter();
  const [items, setItems] = useState<ProjectBoardItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/projects/board")
      .then((res) => res.json())
      .then((body) => setItems(body.data ?? []))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className={styles.container}>
      <h1 className={styles.title}>项目看板</h1>
      <p className={styles.hint}>每张卡片聚合任务集、设备预留与进度总览三类信息</p>

      {loading ? (
        <div className={styles.loading}>加载中…</div>
      ) : items.length === 0 ? (
        <p className={styles.emptyInline}>暂无项目</p>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(360px, 1fr))", gap: 16 }}>
          {items.map((item) => (
            <div key={item.project.id} className={styles.card}>
              <div className={styles.cardHeader}>
                <h2 className={styles.cardTitle}>{item.project.name}</h2>
                <Badge tone={PROJECT_STATUS_TONE[item.project.status]}>
                  {PROJECT_STATUS_LABEL[item.project.status]}
                </Badge>
              </div>
              {item.project.goal ? <p className={styles.goal}>{item.project.goal}</p> : null}
              <p className={styles.metaRow}>
                {PROJECT_DEPARTMENT_LABEL[item.project.department]} · {item.memberCount} 名成员 · {item.project.startAt} ~ {item.project.endAt}
              </p>

              <div className={styles.sectionBlock}>
                <span className={styles.sectionLabel}>任务集</span>
                {item.tasks.length === 0 ? (
                  <span className={styles.emptyInline}>暂无关联任务</span>
                ) : (
                  <div className={styles.taskChips}>
                    {item.tasks.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        className={styles.taskChip}
                        onClick={() => router.push(`/tasks/${t.id}`)}
                        title={TASK_STATUS_LABEL[t.status]}
                      >
                        {t.title}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className={styles.sectionBlock}>
                <span className={styles.sectionLabel}>设备预留</span>
                {item.equipment.length === 0 ? (
                  <span className={styles.emptyInline}>暂无预留设备</span>
                ) : (
                  <div className={styles.equipmentChips}>
                    {item.equipment.map((e) => (
                      <span key={e.id} className={styles.equipmentChip}>
                        {e.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className={styles.sectionBlock}>
                <span className={styles.sectionLabel}>进度总览</span>
                <div className={styles.progressBarTrack}>
                  <div className={styles.progressBarFill} style={{ width: `${item.progress.completionRate}%` }} />
                </div>
                <div className={styles.progressStats}>
                  <span>已完成 {item.progress.completedTasks}</span>
                  <span>进行中 {item.progress.inProgressTasks}</span>
                  <span>待派发 {item.progress.pendingTasks}</span>
                  <span>{item.progress.completionRate}%</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
