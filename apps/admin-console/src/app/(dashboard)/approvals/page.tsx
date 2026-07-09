"use client";

// 审批看板 —— 《任务卡》T14 交付物。待审批队列，L0 概览层：卡片只做
// "通过/返工"一键确定性操作（frontend-logic-design 反模式3规避），查看完整
// 交付物需跳转任务详情页（L1/L2）。
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Board, Button } from "@mediahub/ui-desktop";
import { TASK_STATUS_LABEL } from "../../../lib/mock-task-types";
import styles from "./approvals.module.css";

interface PendingApprovalItem {
  task: {
    id: string;
    taskNo: string;
    title: string;
    status: string;
    deliverableDeadline: string;
    reworkCount: number;
  };
  isDualReview: boolean;
  deptApproved: boolean;
  instructorApproved: boolean;
}

export default function ApprovalsBoardPage(): React.ReactElement {
  const router = useRouter();
  const [items, setItems] = useState<PendingApprovalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function load(): Promise<void> {
    setLoading(true);
    const res = await fetch("/api/approvals");
    const body = await res.json();
    setItems(body.data ?? []);
    setLoading(false);
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleApprove(taskId: string): Promise<void> {
    setBusyId(taskId);
    setMessage(null);
    const res = await fetch(`/api/tasks/${taskId}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "approved" }),
    });
    const body = await res.json();
    if (!res.ok) {
      setMessage(body.error?.message ?? "操作失败");
      setBusyId(null);
      return;
    }
    setMessage(body.data.task.status === "completed" ? "审核通过，任务已完成" : "本轮审核已通过，等待另一位审核人");
    setBusyId(null);
    void load();
  }

  return (
    <div className={styles.container}>
      <h1 className={styles.title}>审批看板</h1>
      <p className={styles.hint}>待审批队列 · 创意视频需部长与指导老师均通过才算完成</p>

      {message ? (
        <div className={styles.messageBanner} role="status">
          {message}
        </div>
      ) : null}

      {loading ? (
        <div className={styles.loading}>加载中…</div>
      ) : (
        <Board
          items={items}
          itemKey={(item) => item.task.id}
          emptyMessage="暂无待审批任务"
          renderCard={(item) => (
            <div className={styles.card}>
              <div className={styles.cardHeader}>
                <span className={styles.taskNo}>{item.task.taskNo}</span>
                <Badge tone="warning">{TASK_STATUS_LABEL[item.task.status as keyof typeof TASK_STATUS_LABEL]}</Badge>
              </div>
              <h2 className={styles.cardTitle}>{item.task.title}</h2>
              {item.task.reworkCount > 0 ? (
                <p className={styles.reworkFlag}>第 {item.task.reworkCount} 次返工</p>
              ) : null}
              {item.isDualReview ? (
                <div className={styles.dualRow}>
                  <Badge tone={item.deptApproved ? "success" : "neutral"}>
                    {item.deptApproved ? "部长已过" : "部长未过"}
                  </Badge>
                  <Badge tone={item.instructorApproved ? "success" : "neutral"}>
                    {item.instructorApproved ? "指导老师已过" : "指导老师未过"}
                  </Badge>
                </div>
              ) : null}
              <div className={styles.cardActions}>
                <Button variant="secondary" onClick={() => router.push(`/tasks/${item.task.id}`)}>
                  查看详情
                </Button>
                <Button
                  variant="primary"
                  disabled={busyId === item.task.id}
                  onClick={() => void handleApprove(item.task.id)}
                >
                  {busyId === item.task.id ? "处理中…" : "审核通过"}
                </Button>
              </div>
            </div>
          )}
        />
      )}
    </div>
  );
}
