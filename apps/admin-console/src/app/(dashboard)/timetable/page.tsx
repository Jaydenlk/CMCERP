"use client";

// 课表管理 —— D1-TIMETABLE 交付物（docs\12 §7.2"admin-console 增加'课表管理'
// 页面（部长/项目组长代填课表功能，含'完整周课表'临时查看权限的例外场景
// 说明）"）。真实端点核对（`apps/api/openapi.json` + `timetable.controller.ts`/
// `timetable.service.ts` 直接核实，4 个端点全部真实存在）：
//   `POST /org/timetable/submissions`         权限 SELF|DH+|+PL（本组）
//   `GET  /org/timetable/slots`               权限 SELF|DH+|+PL（本组）
// 本页只接这两个——`PATCH .../confirm`、`PATCH .../flag-incorrect` 后端硬编码
// `@VisibilityScope("SELF")` 且服务层显式校验 `submission.memberId ===
// callerId`（`timetable.service.ts:226/259`），部长/项目组长/管理员调用必得
// 真实 403 `FORBIDDEN_ROLE`"只有本人能确认自己的课表"——这是后端明确设计
// （确认动作严格限定本人，区别于代填动作，见《接口》§3.1.1 行2 边界场景
// "部长尝试代替本人点击确认 → 403"），故本页不渲染这两个操作入口，不是遗漏，
// 见 mobile-portal `(main)/timetable/page.tsx` 承载"确认/标记有误"（成员本人
// 操作）。
//
// 角色分工（与 mobile-portal 对照，两页合起来覆盖全部 4 个真实端点）：
// - mobile-portal「我的课表」：成员本人拍照上传（`submitChannel=bot_ocr`）+
//   确认/标记有误（`SELF` 独占的两个 PATCH 端点）。
// - admin-console「课表管理」（本页）：部长/项目组长/系统管理员代填 + 查看
//   任意授权范围内成员的已提交时段（`+PL` 例外仅限当前担任项目组长且目标
//   成员在该项目组内，超出范围后端 `assertCanActOnBehalfOf()` 拒绝，见
//   `timetable.service.ts:353-375`）——这正是"完整周课表临时查看权限的例外
//   场景"：本页不做该判据的前端复刻，选择任意成员发起代填/查看请求，真实
//   403 `FORBIDDEN_VISIBILITY` 由后端把关并原样展示，不预先隐藏/禁用选项
//   （同 org/role-assignments 页"入口不可用要说明原因而非静默消失"先例）。
//
// OCR 诚实标注：本页代填表单是纯手动逐条录入时段（不提供图片上传/自动识别
// 入口）——`noop-timetable-ocr-parser.ts` 是占位实现（恒返回"OCR 识别服务
// 尚未接入"），且真实 `createSubmission()` 服务方法本身从不调用任何 OCR
// 解析器（无论 `submitChannel` 取何值，`slots` 字段完全来自调用方直接传入），
// 不存在"上传图片自动识别出时段"这条能力，本页不假装能识别、不提供该入口。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge } from "@mediahub/ui-desktop";
import {
  isMemberFullView,
  type MemberListRow,
} from "../../../lib/org-types";
import {
  BUSY_TYPE_LABEL,
  CONFIRM_STATUS_LABEL,
  DELEGATE_SUBMIT_CHANNELS,
  SUBMIT_CHANNEL_LABEL,
  WEEKDAY_LABEL,
  WEEKDAY_ORDER,
  formatHourRange,
  type TimetableBusyType,
  type TimetableSlotView,
  type TimetableSubmissionView,
  type TimetableSubmitChannel,
  type TimetableWeekday,
} from "../../../lib/timetable-types";
import styles from "./timetable.module.css";

interface SlotRowInput {
  key: string;
  weekday: TimetableWeekday;
  startHour: string;
  endHour: string;
  busyType: TimetableBusyType;
  label: string;
}

let rowKeySeq = 0;
function newRow(): SlotRowInput {
  rowKeySeq += 1;
  return { key: `row-${rowKeySeq}`, weekday: "mon", startHour: "8", endHour: "10", busyType: "class", label: "" };
}

export default function TimetableManagementPage(): React.ReactElement {
  const [members, setMembers] = useState<MemberListRow[]>([]);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [targetMemberId, setTargetMemberId] = useState("");

  const [submitChannel, setSubmitChannel] = useState<TimetableSubmitChannel>("dept_head_fill");
  const [rows, setRows] = useState<SlotRowInput[]>([newRow()]);
  const [creating, setCreating] = useState(false);
  const [createMessage, setCreateMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [lastSubmission, setLastSubmission] = useState<TimetableSubmissionView | null>(null);

  const [weekdayFilter, setWeekdayFilter] = useState<TimetableWeekday | "">("");
  const [startHourFilter, setStartHourFilter] = useState("");
  const [endHourFilter, setEndHourFilter] = useState("");
  const [slots, setSlots] = useState<TimetableSlotView[] | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);

  useEffect(() => {
    // 真实 `org.service.ts MAX_PAGE_SIZE=100`（静默 clamp，同
    // `role-assignments/page.tsx` 先例），请求超过该值不会报错但也不会返回
    // 更多，故直接按真实上限取值，不请求一个会被裁剪的假数字。
    fetch("/api/org/members?pageSize=100")
      .then((res) => res.json())
      .then((body) => {
        if (body?.error) {
          setMembersError(body.error.message ?? "成员名录加载失败");
          return;
        }
        setMembers(body.data ?? []);
      })
      .catch(() => setMembersError("成员名录加载失败，请稍后再试"));
  }, []);

  const memberNameOf = useMemo(() => {
    const map = new Map(members.map((m) => [m.id, m.name]));
    return (id: string) => map.get(id) ?? `${id.slice(0, 8)}…`;
  }, [members]);

  const loadSlots = useCallback(async (): Promise<void> => {
    if (!targetMemberId) {
      setSlots(null);
      return;
    }
    setSlotsLoading(true);
    setSlotsError(null);
    const params = new URLSearchParams({ memberId: targetMemberId });
    if (weekdayFilter) params.set("weekday", weekdayFilter);
    if (startHourFilter !== "") params.set("startHour", startHourFilter);
    if (endHourFilter !== "") params.set("endHour", endHourFilter);

    try {
      const res = await fetch(`/api/timetable/slots?${params.toString()}`);
      const body = await res.json();
      if (!res.ok) {
        setSlotsError(body.error?.message ?? "课表查询失败");
        setSlots(null);
        return;
      }
      setSlots(body.data ?? []);
    } catch {
      setSlotsError("系统开小差了，请稍后再试");
      setSlots(null);
    } finally {
      setSlotsLoading(false);
    }
  }, [targetMemberId, weekdayFilter, startHourFilter, endHourFilter]);

  useEffect(() => {
    void loadSlots();
  }, [loadSlots]);

  function updateRow(key: string, patch: Partial<SlotRowInput>): void {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  function removeRow(key: string): void {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.key !== key)));
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setRowError(null);
    setCreateMessage(null);

    if (!targetMemberId) {
      setRowError("先选一个要代填课表的成员");
      return;
    }

    const parsedSlots: { weekday: TimetableWeekday; startHour: number; endHour: number; busyType: TimetableBusyType; label?: string }[] = [];
    for (const row of rows) {
      const startHour = Number(row.startHour);
      const endHour = Number(row.endHour);
      if (!Number.isInteger(startHour) || startHour < 0 || startHour > 23) {
        setRowError("上课时间需是 0-23 的整数小时");
        return;
      }
      if (!Number.isInteger(endHour) || endHour < 1 || endHour > 24) {
        setRowError("下课时间需是 1-24 的整数小时");
        return;
      }
      if (endHour <= startHour) {
        setRowError("下课时间得比上课时间晚");
        return;
      }
      parsedSlots.push({
        weekday: row.weekday,
        startHour,
        endHour,
        busyType: row.busyType,
        label: row.label.trim() || undefined,
      });
    }

    setCreating(true);
    try {
      const res = await fetch("/api/timetable/submissions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          memberId: targetMemberId,
          submitChannel,
          slots: parsedSlots,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setCreateMessage({ tone: "error", text: body.error?.message ?? "代填提交失败" });
        setLastSubmission(null);
        return;
      }
      setLastSubmission(body.submission ?? null);
      setCreateMessage({
        tone: "success",
        text: `已为 ${memberNameOf(targetMemberId)} 提交 ${parsedSlots.length} 条时段，状态：${CONFIRM_STATUS_LABEL[(body.submission?.confirmStatus as TimetableSubmissionView["confirmStatus"]) ?? "pending_confirmation"]}（需本人在 mobile-portal 确认无误）`,
      });
      setRows([newRow()]);
      void loadSlots();
    } catch {
      setCreateMessage({ tone: "error", text: "系统开小差了，请稍后再试" });
    } finally {
      setCreating(false);
    }
  }

  const slotsByWeekday = useMemo(() => {
    const map = new Map<TimetableWeekday, TimetableSlotView[]>();
    for (const day of WEEKDAY_ORDER) map.set(day, []);
    for (const slot of slots ?? []) {
      map.get(slot.weekday)?.push(slot);
    }
    for (const day of WEEKDAY_ORDER) {
      map.get(day)?.sort((a, b) => a.startHour - b.startHour);
    }
    return map;
  }, [slots]);

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>课表管理</h1>
          <p className={styles.subtitle}>
            部长 / 项目组长（本组）/ 系统管理员为成员代填课表，或查看已提交的占用时段
          </p>
        </div>
      </div>

      {membersError ? (
        <div className={styles.messageBanner} data-tone="error" role="status">
          {membersError}
        </div>
      ) : null}

      <div className={styles.section}>
        <label className={styles.filterField} style={{ maxWidth: 280 }}>
          <span>目标成员</span>
          <select value={targetMemberId} onChange={(e) => setTargetMemberId(e.target.value)}>
            <option value="">选择成员</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
                {isMemberFullView(m) ? `（${m.studentId}）` : ""}
              </option>
            ))}
          </select>
        </label>
        <p className={styles.sectionHint}>
          可见/可代填范围由真实后端裁定：部长以上任意成员均可操作；项目组长仅在当前担任某项目组长
          且目标成员在该项目组内时可操作（"完整周课表临时查看权限"例外场景），超出范围会收到真实
          403 拒绝，本页不做提前拦截。
        </p>
      </div>

      <form className={styles.section} onSubmit={handleSubmit}>
        <h2 className={styles.sectionTitle}>代填课表</h2>
        <p className={styles.sectionHint}>
          逐条手动录入时段——本系统暂未接入课表图片自动识别（OCR 占位服务恒返回"尚未接入"，且提交
          接口本身不解析图片），不提供"上传截图自动生成时段"入口，避免假装能识别。若成员发来了课表
          截图，需要人工看图后在此逐条录入。
        </p>

        <div className={styles.filters}>
          <label className={styles.filterField}>
            <span>代填渠道</span>
            <select value={submitChannel} onChange={(e) => setSubmitChannel(e.target.value as TimetableSubmitChannel)}>
              {DELEGATE_SUBMIT_CHANNELS.map((ch) => (
                <option key={ch} value={ch}>
                  {SUBMIT_CHANNEL_LABEL[ch]}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className={styles.slotRows}>
          {rows.map((row) => (
            <div className={styles.slotRow} key={row.key}>
              <label>
                <span>星期</span>
                <select value={row.weekday} onChange={(e) => updateRow(row.key, { weekday: e.target.value as TimetableWeekday })}>
                  {WEEKDAY_ORDER.map((day) => (
                    <option key={day} value={day}>
                      {WEEKDAY_LABEL[day]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>起（时）</span>
                <input
                  type="number"
                  min={0}
                  max={23}
                  value={row.startHour}
                  onChange={(e) => updateRow(row.key, { startHour: e.target.value })}
                />
              </label>
              <label>
                <span>止（时）</span>
                <input
                  type="number"
                  min={1}
                  max={24}
                  value={row.endHour}
                  onChange={(e) => updateRow(row.key, { endHour: e.target.value })}
                />
              </label>
              <label>
                <span>类型</span>
                <select value={row.busyType} onChange={(e) => updateRow(row.key, { busyType: e.target.value as TimetableBusyType })}>
                  {(["class", "unavailable_other"] as TimetableBusyType[]).map((bt) => (
                    <option key={bt} value={bt}>
                      {BUSY_TYPE_LABEL[bt]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>备注（选填）</span>
                <input
                  type="text"
                  placeholder="课程名等"
                  value={row.label}
                  onChange={(e) => updateRow(row.key, { label: e.target.value })}
                  maxLength={100}
                />
              </label>
              <button
                type="button"
                className={styles.removeRowButton}
                onClick={() => removeRow(row.key)}
                disabled={rows.length <= 1}
                aria-label="删除这一行"
              >
                ×
              </button>
            </div>
          ))}
        </div>

        <button type="button" className={styles.addRowButton} onClick={() => setRows((prev) => [...prev, newRow()])}>
          + 添加时段
        </button>

        {rowError ? <p className={styles.errorText}>{rowError}</p> : null}

        <div className={styles.actionRow}>
          <button type="submit" className={styles.primaryButton} disabled={creating}>
            {creating ? "提交中…" : "提交代填"}
          </button>
        </div>

        {createMessage ? (
          <div className={styles.messageBanner} data-tone={createMessage.tone} role="status">
            {createMessage.text}
          </div>
        ) : null}

        {lastSubmission ? (
          <p className={styles.sectionHint}>
            本次提交记录 ID：{lastSubmission.id} —— 确认/标记有误只能由本人在 mobile-portal「我的课表」
            操作（后端 `SELF` 独占，代填人无法代确认，见页面顶部说明）。
          </p>
        ) : null}
      </form>

      <div className={styles.section}>
        <h2 className={styles.sectionTitle}>已提交时段（占用即“忙”，网格空白处即空闲）</h2>
        <div className={styles.filters}>
          <label className={styles.filterField}>
            <span>星期筛选</span>
            <select value={weekdayFilter} onChange={(e) => setWeekdayFilter(e.target.value as TimetableWeekday | "")}>
              <option value="">全部</option>
              {WEEKDAY_ORDER.map((day) => (
                <option key={day} value={day}>
                  {WEEKDAY_LABEL[day]}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.filterField}>
            <span>起始小时筛选</span>
            <input type="number" min={0} max={23} placeholder="不限" value={startHourFilter} onChange={(e) => setStartHourFilter(e.target.value)} />
          </label>
          <label className={styles.filterField}>
            <span>结束小时筛选</span>
            <input type="number" min={1} max={24} placeholder="不限" value={endHourFilter} onChange={(e) => setEndHourFilter(e.target.value)} />
          </label>
        </div>

        {!targetMemberId ? (
          <p className={styles.sectionHint}>先在上方选择目标成员</p>
        ) : slotsError ? (
          <div className={styles.messageBanner} data-tone="error" role="status">
            {slotsError}
          </div>
        ) : slotsLoading ? (
          <div className={styles.loading}>加载中…</div>
        ) : (
          <div className={styles.weekGrid}>
            {WEEKDAY_ORDER.map((day) => {
              const daySlots = slotsByWeekday.get(day) ?? [];
              return (
                <div className={styles.dayColumn} key={day}>
                  <span className={styles.dayLabel}>{WEEKDAY_LABEL[day]}</span>
                  {daySlots.length === 0 ? (
                    <span className={styles.emptyDay}>空闲</span>
                  ) : (
                    daySlots.map((slot) => (
                      <div
                        key={slot.id}
                        className={`${styles.slotChip} ${slot.unconfirmed ? styles.slotChipUnconfirmed : ""}`}
                      >
                        <span className={styles.slotChipHour}>{formatHourRange(slot.startHour, slot.endHour)}</span>
                        <span className={styles.slotChipMeta}>
                          {BUSY_TYPE_LABEL[slot.busyType]}
                          {slot.label ? ` · ${slot.label}` : ""}
                        </span>
                        {slot.unconfirmed ? (
                          <Badge tone="warning">需人工核实</Badge>
                        ) : null}
                      </div>
                    ))
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
