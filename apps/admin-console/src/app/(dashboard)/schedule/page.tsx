"use client";

// 排班表 —— 《任务卡》T27 交付物（周/月视图，PRD §4.11"基于无课表的智能排班"）。
//
// 设计判断（frontend-logic-design + ui-ux-pro-max）：
// - L0 概览层：周视图用 7 列网格一眼看清"谁哪天值班"，月视图退化为按周分组
//   的列表（避免月历格子在桌面 1280px 容器内单元格过窄、姓名被截断——同
//   `truncation-strategy` 判据"优先换行而非截断"，月视图选择列表布局而非
//   传统日历格子，规避这个问题而不是靠 CSS 硬挤）。
// - `requiresManualReview`（课表 unconfirmed 参与排班）用与"逾期"不同的
//   warning 色调标注（不是 danger——这不是错误，是"需要人工看一眼"的提示，
//   `color-not-only`：色块旁必须有文字"需人工核实"，不仅靠颜色）。
// - 冲突检测区（课程/任务/设备三重冲突）复用 `Badge`/列表展示，逐项列出而非
//   合并（对齐《接口》§3.9 行4"全部列出而非只报第一个"）。
//
// 只读注意：本页排班生成（`POST /schedule/duty-roster`）不在本页面提供表单
// 入口——任务卡范围是"排班表"展示页而非排班生成器，生成动作留给 Bot/后台
// 任务（同数据看板"禁止新增写表单"边界的延伸判断，排班表页面本身聚焦于
// "查看已排班结果+冲突检测"，不重复实现一个独立的排班生成表单）。
import { useEffect, useState } from "react";
import { Badge } from "@mediahub/ui-desktop";
import {
  WEEKDAY_LABEL,
  WEEKDAY_ORDER,
  type MockCalendarEntry,
  type MockDutyRosterEntry,
  type MockScheduleConflictHit,
  type MockWeekday,
} from "../../../lib/mock-schedule-data";
import styles from "./schedule.module.css";

type ScheduleView = "week" | "month";

const VIEW_OPTIONS: { value: ScheduleView; label: string }[] = [
  { value: "week", label: "周视图" },
  { value: "month", label: "月视图" },
];

function weekdayOf(iso: string): MockWeekday {
  const order: MockWeekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  return order[new Date(iso).getUTCDay()]!;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getUTCHours()).padStart(2, "0")}:00`;
}

const CONFLICT_TYPE_LABEL: Record<MockScheduleConflictHit["type"], string> = {
  course: "课程冲突",
  task: "任务冲突",
  equipment: "设备冲突",
};

function conflictDescription(hit: MockScheduleConflictHit): string {
  if (hit.type === "course") {
    return `${WEEKDAY_LABEL[hit.weekday]} ${hit.startHour}:00-${hit.endHour}:00${hit.unconfirmed ? "（课表待确认）" : ""}`;
  }
  if (hit.type === "task") {
    return `${hit.taskTitle}：${formatDateTime(hit.startAt)} - ${formatDateTime(hit.endAt)}`;
  }
  return `${hit.equipmentName}：${formatDateTime(hit.requestedStartAt)} - ${formatDateTime(hit.requestedEndAt)}`;
}

export default function SchedulePage(): React.ReactElement {
  const [view, setView] = useState<ScheduleView>("week");
  const [roster, setRoster] = useState<MockDutyRosterEntry[]>([]);
  const [calendar, setCalendar] = useState<MockCalendarEntry[]>([]);
  const [feishuSyncFailed, setFeishuSyncFailed] = useState(false);
  const [conflicts, setConflicts] = useState<MockScheduleConflictHit[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setErrorMessage(null);
    Promise.all([
      fetch("/api/schedule/duty-roster").then((r) => r.json()),
      fetch("/api/schedule/my-calendar").then((r) => r.json()),
      fetch(
        `/api/schedule/conflicts?startAt=${encodeURIComponent("2026-07-13T00:00:00.000Z")}&endAt=${encodeURIComponent("2026-07-20T00:00:00.000Z")}&memberId=mock-member-staff-003`,
      ).then((r) => r.json()),
    ])
      .then(([rosterBody, calendarBody, conflictsBody]) => {
        setRoster(rosterBody.data ?? []);
        setCalendar(calendarBody.data ?? []);
        setFeishuSyncFailed(Boolean(calendarBody.feishuSyncFailed));
        if (conflictsBody.error) {
          setConflicts([]);
        } else {
          setConflicts(conflictsBody.data ?? []);
        }
      })
      .catch(() => setErrorMessage("网络开小差了，请稍后再试"))
      .finally(() => setLoading(false));
  }, []);

  const rosterByWeekday: Record<MockWeekday, MockDutyRosterEntry[]> = {
    sun: [],
    mon: [],
    tue: [],
    wed: [],
    thu: [],
    fri: [],
    sat: [],
  };
  for (const entry of roster) {
    rosterByWeekday[weekdayOf(entry.startAt)].push(entry);
  }

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>排班表</h1>
          <p className={styles.subtitle}>值班/活动人力排布，自动规避课程冲突，课程/任务/设备三重冲突检测</p>
        </div>
        <div className={styles.viewTabs} role="tablist" aria-label="视图切换">
          {VIEW_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="tab"
              aria-selected={view === opt.value}
              className={view === opt.value ? `${styles.viewTab} ${styles.viewTabActive}` : styles.viewTab}
              onClick={() => setView(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? <div className={styles.loading}>加载中…</div> : null}
      {errorMessage ? <p className={styles.errorBanner}>{errorMessage}</p> : null}

      {!loading && !errorMessage ? (
        <>
          <section className={styles.card}>
            <h2 className={styles.cardTitle}>{view === "week" ? "本周排班" : "本月排班"}</h2>
            {view === "week" ? (
              <div className={styles.weekGrid}>
                {WEEKDAY_ORDER.map((wd) => (
                  <div key={wd} className={styles.dayColumn}>
                    <span className={styles.dayLabel}>{WEEKDAY_LABEL[wd]}</span>
                    {rosterByWeekday[wd].length === 0
                      ? null
                      : rosterByWeekday[wd].map((entry) => (
                          <div
                            key={entry.id}
                            className={entry.requiresManualReview ? `${styles.dutyEntry} ${styles.dutyEntryReview}` : styles.dutyEntry}
                          >
                            {entry.memberName}
                            {entry.requiresManualReview ? "（需人工核实）" : ""}
                          </div>
                        ))}
                  </div>
                ))}
              </div>
            ) : (
              <ul className={styles.calendarList}>
                {roster.length === 0 ? (
                  <li className={styles.subtitle}>本月暂无排班记录</li>
                ) : (
                  roster.map((entry) => (
                    <li key={entry.id} className={styles.calendarRow}>
                      <span>
                        {entry.memberName} · {formatDateTime(entry.startAt)} - {formatDateTime(entry.endAt)}
                      </span>
                      {entry.requiresManualReview ? <Badge tone="warning">需人工核实</Badge> : <Badge tone="success">已确认</Badge>}
                    </li>
                  ))
                )}
              </ul>
            )}
          </section>

          <section className={styles.card}>
            <h2 className={styles.cardTitle}>我的日程</h2>
            {feishuSyncFailed ? (
              <p className={styles.warningBanner} role="alert">
                飞书日历暂时同步不了，下面展示的是本地日程数据，飞书那边恢复后会自动补上
              </p>
            ) : null}
            {calendar.length === 0 ? (
              <p className={styles.subtitle}>本月暂无日程安排</p>
            ) : (
              <ul className={styles.calendarList}>
                {calendar.map((entry, idx) => (
                  <li key={idx} className={styles.calendarRow}>
                    <span>{entry.title}</span>
                    <span>
                      {formatDateTime(entry.startAt)} - {formatDateTime(entry.endAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={styles.card}>
            <h2 className={styles.cardTitle}>冲突检测</h2>
            {conflicts.length === 0 ? (
              <p className={styles.subtitle}>本周暂无冲突</p>
            ) : (
              <ul className={styles.conflictList}>
                {conflicts.map((hit, idx) => (
                  <li key={idx} className={styles.conflictRow}>
                    <Badge tone="danger">{CONFLICT_TYPE_LABEL[hit.type]}</Badge>
                    <span>{conflictDescription(hit)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
