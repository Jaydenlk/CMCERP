"use client";

// 任务列表页 —— 《任务卡》T14 交付物。
// 设计判断（frontend-logic-design L2 管理层 + ui-ux-pro-max `data-density`/
// `empty-states`）：桌面端任务列表承载"筛选 + 分页 + 批量入口暗示"，行内点击
// 统一跳转详情页（L2→L1，不用弹窗，避免任务信息被截断，见任务交付记录设计
// 诊断摘要）。批量操作按钮**不在本页直接触发**——《架构》§4.3 判据：批量派发
// 通道来自 Bot 深链，网页本身不提供"发起批量"的入口，只提供"提示如何发起"
// 的说明区（避免用户以为能在此处直接点出批量派发而受挫，属渐进式披露的
// "入口暗示"而非"伪造入口"）。
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Pagination, Table, type TableColumn } from "@mediahub/ui-desktop";
import type { MockTask } from "../../../lib/mock-task-data";
import {
  TASK_PRIORITY_LABEL,
  TASK_STATUS_LABEL,
  type TaskPriority,
  type TaskStatus,
} from "../../../lib/mock-task-types";
import styles from "./tasks.module.css";

const STATUS_OPTIONS: { value: TaskStatus | ""; label: string }[] = [
  { value: "", label: "全部状态" },
  { value: "pending_dispatch", label: "待派发" },
  { value: "dispatched_pending_accept", label: "已派发/待接收" },
  { value: "accepted_in_progress", label: "已接收/进行中" },
  { value: "pending_review", label: "待交付/待审核" },
  { value: "completed", label: "已完成" },
  { value: "reworking", label: "返工中" },
];

const PRIORITY_OPTIONS: { value: TaskPriority | ""; label: string }[] = [
  { value: "", label: "全部优先级" },
  { value: "urgent", label: "紧急" },
  { value: "high", label: "高" },
  { value: "medium", label: "中" },
  { value: "low", label: "低" },
];

const STATUS_TONE: Record<TaskStatus, "neutral" | "info" | "success" | "warning" | "danger"> = {
  pending_dispatch: "warning",
  dispatched_pending_accept: "info",
  accepted_in_progress: "info",
  pending_review: "warning",
  completed: "success",
  archived: "neutral",
  rejected: "danger",
  reassigned: "neutral",
  timed_out: "danger",
  cancelled: "neutral",
  reworking: "danger",
};

function formatDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export default function TasksListPage(): React.ReactElement {
  const router = useRouter();
  const [status, setStatus] = useState<TaskStatus | "">("");
  const [priority, setPriority] = useState<TaskPriority | "">("");
  const [page, setPage] = useState(1);
  const [tasks, setTasks] = useState<MockTask[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const pageSize = 20;

  useEffect(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (priority) params.set("priority", priority);
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
    fetch(`/api/tasks?${params.toString()}`)
      .then((res) => res.json())
      .then((body) => {
        setTasks(body.data ?? []);
        setTotal(body.meta?.total ?? 0);
      })
      .finally(() => setLoading(false));
  }, [status, priority, page]);

  useEffect(() => {
    setSelected(new Set());
  }, [status, priority, page]);

  const columns: TableColumn<MockTask>[] = useMemo(
    () => [
      { key: "taskNo", header: "任务编号", width: "140px", render: (t) => <span className={styles.taskNo}>{t.taskNo}</span> },
      { key: "title", header: "标题", render: (t) => t.title },
      {
        key: "status",
        header: "状态",
        width: "140px",
        render: (t) => <Badge tone={STATUS_TONE[t.status]}>{TASK_STATUS_LABEL[t.status]}</Badge>,
      },
      { key: "priority", header: "优先级", width: "90px", render: (t) => TASK_PRIORITY_LABEL[t.priority] },
      { key: "deadline", header: "交付截止", width: "110px", render: (t) => formatDate(t.deliverableDeadline) },
    ],
    [],
  );

  const selectedCount = selected.size;

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>任务列表</h1>
      </div>

      <div className={styles.filters}>
        <label className={styles.filterField}>
          <span>状态</span>
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as TaskStatus | "");
              setPage(1);
            }}
          >
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.filterField}>
          <span>优先级</span>
          <select
            value={priority}
            onChange={(e) => {
              setPriority(e.target.value as TaskPriority | "");
              setPage(1);
            }}
          >
            {PRIORITY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {selectedCount >= 5 ? (
        <div className={styles.batchHint} role="status">
          已选 {selectedCount} 条 · 批量操作请在飞书 Bot 内发起，Bot 会生成专用链接跳转到批量派发页
        </div>
      ) : null}

      {loading ? (
        <div className={styles.loading}>加载中…</div>
      ) : (
        <>
          <Table
            columns={columns}
            rows={tasks}
            rowKey={(t) => t.id}
            selectable
            selectedKeys={selected}
            onToggleRow={(key) => {
              setSelected((prev) => {
                const next = new Set(prev);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              });
            }}
            onToggleAll={(checked) => {
              setSelected(checked ? new Set(tasks.map((t) => t.id)) : new Set());
            }}
            onRowClick={(t) => router.push(`/tasks/${t.id}`)}
            emptyMessage="没有符合条件的任务"
          />
          <Pagination page={page} pageSize={pageSize} total={total} onPageChange={setPage} />
        </>
      )}
    </div>
  );
}
