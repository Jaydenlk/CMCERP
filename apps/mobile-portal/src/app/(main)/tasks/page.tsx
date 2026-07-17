"use client";

import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { useRouter } from "next/navigation";
import { Card, TaskCard, colors, radius, spacing, typography } from "@mediahub/ui-mobile";
import type { TaskCardData, TaskCardStatus } from "@mediahub/ui-mobile";
import { readSession } from "../../../lib/session";
import { fetchMyTasks, TaskApiError } from "../../../lib/task-api-client";
import type { MockTask } from "../../../lib/mock-task-data";

/**
 * 我的任务列表（L0 概览层）—— 高频"接单"链路第 2 步（登录→列表→点开→接受→进行中）。
 * frontend-logic-design 诊断：单一扁平列表 + 顶部 Tab 筛选"待处理/进行中/已完成"三态，
 * 不做多级分类（任务本身状态枚举已够复杂，二次归类会制造额外认知负担，MECE 互斥性检查：
 * 三个筛选桶按状态互斥归类，覆盖全部 status 分支，无遗漏）。
 */
export default function TaskListPage(): ReactElement {
  const router = useRouter();
  const [tasks, setTasks] = useState<MockTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>("pending");

  useEffect(() => {
    const session = readSession();
    if (!session) {
      router.replace("/login");
      return;
    }
    fetchMyTasks()
      .then(setTasks)
      .catch((err) => {
        setError(err instanceof TaskApiError ? err.message : "任务列表加载失败，请稍后再试");
      });
  }, [router]);

  if (error) {
    return (
      <PageShell>
        <Banner>{error}</Banner>
      </PageShell>
    );
  }

  if (!tasks) {
    return (
      <PageShell>
        <p style={{ color: colors.muted, fontSize: typography.size.sm }}>加载中…</p>
      </PageShell>
    );
  }

  const filtered = tasks.filter((task) => matchesFilter(task.status, filter));

  return (
    <PageShell>
      <FilterTabs active={filter} onChange={setFilter} counts={countByFilter(tasks)} />
      {filtered.length === 0 ? (
        <Card>
          <p style={{ margin: 0, color: colors.muted, fontSize: typography.size.sm }}>
            {EMPTY_TEXT[filter]}
          </p>
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: spacing.md }}>
          {filtered.map((task) => (
            <TaskCard key={task.id} task={toCardData(task)} onClick={() => router.push(`/tasks/${task.id}`)} />
          ))}
        </div>
      )}
    </PageShell>
  );
}

type FilterKey = "pending" | "in_progress" | "done";

const FILTER_LABEL: Record<FilterKey, string> = {
  pending: "待处理",
  in_progress: "进行中",
  done: "已完成",
};

const EMPTY_TEXT: Record<FilterKey, string> = {
  pending: "暂时没有待处理的任务，歇一下吧",
  in_progress: "暂时没有进行中的任务",
  done: "还没有已完成的任务记录",
};

function matchesFilter(status: MockTask["status"], filter: FilterKey): boolean {
  if (filter === "pending") return status === "dispatched_pending_accept";
  if (filter === "in_progress") return status === "accepted_in_progress" || status === "pending_review";
  return status === "completed" || status === "rejected" || status === "reassigned" || status === "timed_out";
}

function countByFilter(tasks: MockTask[]): Record<FilterKey, number> {
  return {
    pending: tasks.filter((t) => matchesFilter(t.status, "pending")).length,
    in_progress: tasks.filter((t) => matchesFilter(t.status, "in_progress")).length,
    done: tasks.filter((t) => matchesFilter(t.status, "done")).length,
  };
}

function toCardData(task: MockTask): TaskCardData {
  return {
    id: task.id,
    title: task.title,
    status: task.status as TaskCardStatus,
    scheduleText: task.shootStartAtText,
    locationText: task.shootLocation,
    deliverableSummary: `${task.deliverableType} · ${task.deliverableDeadlineText}`,
  };
}

function FilterTabs({
  active,
  onChange,
  counts,
}: {
  active: FilterKey;
  onChange: (key: FilterKey) => void;
  counts: Record<FilterKey, number>;
}): ReactElement {
  return (
    <div style={{ display: "flex", gap: spacing.sm }}>
      {(Object.keys(FILTER_LABEL) as FilterKey[]).map((key) => {
        const isActive = key === active;
        return (
          <button
            key={key}
            type="button"
            onClick={() => onChange(key)}
            style={{
              flex: 1,
              minHeight: 44,
              border: `1.5px solid ${isActive ? colors.primary : colors.border}`,
              borderRadius: radius.pill,
              backgroundColor: isActive ? colors.primary : colors.surface,
              color: isActive ? colors.onPrimary : colors.foreground,
              fontSize: typography.size.sm,
              fontWeight: isActive ? typography.weight.semibold : typography.weight.medium,
              cursor: "pointer",
              touchAction: "manipulation",
            }}
          >
            {FILTER_LABEL[key]}
            {counts[key] > 0 ? `(${counts[key]})` : ""}
          </button>
        );
      })}
    </div>
  );
}

function PageShell({ children }: { children: React.ReactNode }): ReactElement {
  return (
    <main
      style={{
        padding: spacing.xl,
        display: "flex",
        flexDirection: "column",
        gap: spacing.lg,
        fontFamily: typography.fontFamily,
        maxWidth: 480,
        marginLeft: "auto",
        marginRight: "auto",
      }}
    >
      <h1
        style={{
          margin: 0,
          fontSize: typography.size.xl,
          fontWeight: typography.weight.bold,
          fontFamily: typography.fontFamilyDisplay,
          color: colors.foreground,
        }}
      >
        我的任务
      </h1>
      {children}
    </main>
  );
}

function Banner({ children }: { children: React.ReactNode }): ReactElement {
  return (
    <div
      role="alert"
      style={{
        backgroundColor: colors.dangerSurface,
        border: `1px solid ${colors.danger}55`,
        color: colors.foreground,
        borderRadius: radius.md,
        padding: `${spacing.sm}px ${spacing.md}px`,
        fontSize: typography.size.sm,
      }}
    >
      {children}
    </div>
  );
}
