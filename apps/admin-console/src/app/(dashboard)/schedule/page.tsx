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
//
// 【接线】fanout/schedule：本页从消费 `mock-schedule-data.ts` 固定数据类型改为
// 直连真实 apps/api 响应形状（`GET /schedule/duty-roster`/`my-calendar`/`conflicts`）。
// `WEEKDAY_LABEL`/`WEEKDAY_ORDER`/`MockWeekday` 是纯 UI 词汇表（周几中文标签、
// 展示顺序），不承载业务数据，继续复用不算 mock 残留。
//
// 已知后端字段缺口（不在本卡范围内新增/伪造，登记报 leader）：真实
// `schedule.service.ts toDutyRosterEntryView()` 只返回 `memberId`，没有
// `memberName`——`DutyRosterEntry` 实体虽有 `member` 关联但 service 层未
// select/展开成员姓名字段（`apps/api/src/modules/schedule/schedule.service.ts`
// `toDutyRosterEntryView()`）。本页因此直接展示 `memberId`（真实值，非占位），
// 不自造姓名映射表——org 成员管理模块本身也无任何前端接线（docs/11 §2.4），
// 姓名展示需要后端补 `memberName` 字段或前端接入 org 成员查询后才能做，
// 属于后端/另一个模块的缺口，不是本次 route.ts 接线可以解决的问题。
import { useEffect, useState } from "react";
import { Badge } from "@mediahub/ui-desktop";
import { WEEKDAY_LABEL, WEEKDAY_ORDER, type MockWeekday } from "../../../lib/mock-schedule-data";
import styles from "./schedule.module.css";

/** 真实 `DutyRosterEntryView`（`schedule.service.ts`）—— JSON 序列化后 Date 字段为 ISO 字符串。
 * 无 `memberName`（见上方"已知后端字段缺口"说明），页面展示 `memberId`。 */
interface DutyRosterEntry {
  id: string;
  memberId: string;
  startAt: string;
  endAt: string;
  requiresManualReview: boolean;
}

/** 真实 `MyCalendarEntry`（`schedule.service.ts`），字段集合与既有 mock 形状一致。 */
interface CalendarEntry {
  source: "duty_roster" | "task_occupied" | "feishu";
  title: string;
  startAt: string;
  endAt: string;
}

/** 真实 `ScheduleConflictHit`（`schedule-conflict-detector.ts`），字段集合与既有 mock 形状一致。 */
type ScheduleConflictHit =
  | { type: "course"; weekday: MockWeekday; startHour: number; endHour: number; unconfirmed: boolean }
  | { type: "task"; taskId: string; taskTitle: string; startAt: string; endAt: string }
  | {
      type: "equipment";
      borrowRecordId: string;
      equipmentId: string;
      equipmentName: string;
      requestedStartAt: string;
      requestedEndAt: string;
    };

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

const CONFLICT_TYPE_LABEL: Record<ScheduleConflictHit["type"], string> = {
  course: "课程冲突",
  task: "任务冲突",
  equipment: "设备冲突",
};

function conflictDescription(hit: ScheduleConflictHit): string {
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
  const [roster, setRoster] = useState<DutyRosterEntry[]>([]);
  const [calendar, setCalendar] = useState<CalendarEntry[]>([]);
  const [feishuSyncFailed, setFeishuSyncFailed] = useState(false);
  const [conflicts, setConflicts] = useState<ScheduleConflictHit[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setErrorMessage(null);
    // 冲突检测查询窗口：以"当前时刻起 7 天"为默认范围（真实 `startAt`/`endAt` 是
    // 必填 query，见 `ScheduleConflictsQueryDto`）——不再用写死的 mock 日期
    // （原 2026-07-13~07-20 固定值来自 mock 数据集演示场景，真实排班段的时间
    // 完全由后端数据决定，前端只负责给出"查未来一周"这个业务窗口）。`memberId`
    // 不显式传，由 route.ts 侧从真实 JWT 里默认填充为当前登录成员本人
    // （见 `api/schedule/conflicts/route.ts` 头部注释）。
    const now = new Date();
    const weekLater = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    Promise.all([
      fetch("/api/schedule/duty-roster").then((r) => r.json()),
      fetch("/api/schedule/my-calendar").then((r) => r.json()),
      fetch(
        `/api/schedule/conflicts?startAt=${encodeURIComponent(now.toISOString())}&endAt=${encodeURIComponent(weekLater.toISOString())}`,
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

  const rosterByWeekday: Record<MockWeekday, DutyRosterEntry[]> = {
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
                            {entry.memberId}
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
                        {entry.memberId} · {formatDateTime(entry.startAt)} - {formatDateTime(entry.endAt)}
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
