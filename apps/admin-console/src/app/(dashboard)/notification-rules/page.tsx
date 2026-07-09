"use client";

// 通知规则配置 —— 《任务卡》T38 交付物，权限门槛 `+SA`。
//
// 正常流程（任务卡 step 3）：①系统管理员登录→②选中"任务超时提醒"事件→
// ③调整渠道顺序→④保存生效。
// 边界场景（任务卡 step 4）：非 `+SA` 角色访问本页→403 拦截。
//
// 权限口子复用（硬约束，同 T22 weight-config 先例）：403 判定完全由后端
// （mock BFF `GET /notification/rules` 返回 403 `FORBIDDEN_ROLE`）决定，
// 本页收到 403 响应后才渲染拦截态，不在前端本地根据 `session.isSystemAdmin`
// 提前拦截——避免"前端判断和后端判断两份逻辑，将来不同步"的口子。
//
// 信息架构（frontend-logic-design MECE + 深度模型）：
// - L0 概览：左栏 14 条规则列表，每行展示触发事件名 + 渠道/免打扰/聚合模式
//   摘要徽标，互斥穷尽（14 个触发事件闭集，唯一索引保证每事件仅一条规则）。
// - L1/L2 编辑：右栏为选中规则的编辑表单，同一页面内联展示（不跳转/不弹窗）
//   ——编辑内容涉及多字段联动校验（渠道顺序+免打扰+聚合模式），适合常驻可见
//   而非一次性 Modal（ui-ux-pro-max container-decision-tree：需要保持上下文
//   对比"列表里其他规则长什么样"时用同页面布局而非弹窗）。
// - 一致性矩阵：14 行规则的点击行为完全一致（点击→右栏加载该规则表单），
//   不存在"部分可点部分不可点"的深度不一致问题。
//
// 防配错设计（诊断结论，呼应任务卡"14种触发事件×多渠道排序，如何防止用户
// 配置错误"）：
// 1. 渠道顺序调整用"上移/下移"按钮而非纯拖拽——键盘可达、无需引入新的拖拽
//    依赖（本仓库桌面组件库当前无任何拖拽库先例），符合 ui-ux-pro-max
//    `gesture-alternative`（不得仅靠手势，需保留可见控件）。
// 2. `channelsInOrder` 含 `sms` 但当前环境 `SMS_PROVIDER=none` 时，用
//    `Badge tone="warning"` 标注"已配置但当前环境未启用，将自动跳过"——
//    禁止用 `tone="danger"`，避免管理员误判为发送失败反复重试/反复找技术支持
//    （任务卡硬约束，对齐 T34）。
// 3. `quietHoursRespected` 从 true 切到 false 时，展示常驻警示条（非 toast），
//    警示条只要该值为 false 就一直可见，不随时间消失——禁止无提示静默保存
//    （任务卡硬约束）。
import { useEffect, useState } from "react";
import { Badge, Button } from "@mediahub/ui-desktop";
import {
  aggregationModeLabelOf,
  channelLabelOf,
  recipientRoleLabelOf,
  triggerEventLabelOf,
  NOTIFICATION_AGGREGATION_MODES,
  NOTIFICATION_CHANNEL_NAMES,
  NOTIFICATION_RECIPIENT_ROLES,
  QUIET_HOURS_LABEL,
  type MockNotificationRule,
  type NotificationAggregationMode,
  type NotificationChannelName,
  type NotificationRecipientRole,
} from "../../../lib/mock-notification-data";
import styles from "./notification-rules.module.css";

type LoadState =
  | { kind: "loading" }
  | { kind: "forbidden"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; rules: MockNotificationRule[]; smsProviderEnv: "none" | "twilio" | "telnyx" };

interface EditDraft {
  triggerEvent: string;
  recipientRoleScope: NotificationRecipientRole[];
  channelsInOrder: NotificationChannelName[];
  quietHoursRespected: boolean;
  aggregationMode: NotificationAggregationMode;
}

function toDraft(rule: MockNotificationRule): EditDraft {
  return {
    triggerEvent: rule.triggerEvent,
    recipientRoleScope: [...rule.recipientRoleScope],
    channelsInOrder: [...rule.channelsInOrder],
    quietHoursRespected: rule.quietHoursRespected,
    aggregationMode: rule.aggregationMode,
  };
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export default function NotificationRulesPage(): React.ReactElement {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [selectedEvent, setSelectedEvent] = useState<string | null>(null);
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  async function load(preserveSelection: boolean): Promise<void> {
    const res = await fetch("/api/notification/rules");
    const body = await res.json();
    if (res.status === 403) {
      setState({ kind: "forbidden", message: body.error?.message ?? "需要系统管理员权限" });
      return;
    }
    if (!res.ok) {
      setState({ kind: "error", message: body.error?.message ?? "加载失败" });
      return;
    }
    const rules: MockNotificationRule[] = body.data ?? [];
    setState({ kind: "ready", rules, smsProviderEnv: body.smsProviderEnv ?? "none" });
    if (!preserveSelection) {
      const first = rules[0];
      if (first) {
        setSelectedEvent(first.triggerEvent);
        setDraft(toDraft(first));
      }
    }
  }

  useEffect(() => {
    void load(false);
  }, []);

  function handleSelectRule(rule: MockNotificationRule): void {
    setSelectedEvent(rule.triggerEvent);
    setDraft(toDraft(rule));
    setSaveError(null);
    setSaveMessage(null);
  }

  function toggleRole(role: NotificationRecipientRole): void {
    if (!draft) return;
    const has = draft.recipientRoleScope.includes(role);
    const next = has
      ? draft.recipientRoleScope.filter((r) => r !== role)
      : [...draft.recipientRoleScope, role];
    setDraft({ ...draft, recipientRoleScope: next });
    setSaveMessage(null);
  }

  function toggleChannel(channel: NotificationChannelName): void {
    if (!draft) return;
    const has = draft.channelsInOrder.includes(channel);
    const next = has
      ? draft.channelsInOrder.filter((c) => c !== channel)
      : [...draft.channelsInOrder, channel];
    setDraft({ ...draft, channelsInOrder: next });
    setSaveMessage(null);
  }

  function moveChannel(index: number, direction: -1 | 1): void {
    if (!draft) return;
    const target = index + direction;
    if (target < 0 || target >= draft.channelsInOrder.length) return;
    const next = [...draft.channelsInOrder];
    const current = next[index];
    const swapped = next[target];
    if (current === undefined || swapped === undefined) return;
    next[index] = swapped;
    next[target] = current;
    setDraft({ ...draft, channelsInOrder: next });
    setSaveMessage(null);
  }

  function setQuietHours(value: boolean): void {
    if (!draft) return;
    setDraft({ ...draft, quietHoursRespected: value });
    setSaveMessage(null);
  }

  function setAggregationMode(value: NotificationAggregationMode): void {
    if (!draft) return;
    setDraft({ ...draft, aggregationMode: value });
    setSaveMessage(null);
  }

  async function handleSave(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setSaveError(null);
    setSaveMessage(null);
    if (!draft) return;

    if (draft.recipientRoleScope.length === 0) {
      setSaveError("接收角色至少要选一个，不然规则等于没人收得到");
      return;
    }
    if (draft.channelsInOrder.length === 0) {
      setSaveError("渠道顺序至少要选一个，不然规则没有实际送达路径");
      return;
    }

    setSaving(true);
    const res = await fetch(`/api/notification/rules/${draft.triggerEvent}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientRoleScope: draft.recipientRoleScope,
        channelsInOrder: draft.channelsInOrder,
        quietHoursRespected: draft.quietHoursRespected,
        aggregationMode: draft.aggregationMode,
      }),
    });
    const body = await res.json();
    setSaving(false);
    if (!res.ok) {
      setSaveError(body.error?.message ?? "保存失败");
      return;
    }
    setSaveMessage(
      `${triggerEventLabelOf(draft.triggerEvent as MockNotificationRule["triggerEvent"])}规则已更新，生效时间 ${formatDateTime(body.data.updatedAt)}`,
    );
    await load(true);
  }

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>通知规则</h1>
        <p className={styles.subtitle}>配置每类事件的接收角色、渠道顺序、免打扰与聚合方式</p>
      </div>

      <section className={styles.card}>
        {state.kind === "loading" ? <div className={styles.loading}>加载中…</div> : null}

        {state.kind === "forbidden" ? (
          <div className={styles.forbidden} role="alert">
            <p className={styles.forbiddenTitle}>{state.message}</p>
            <p className={styles.subtitle}>通知规则关系到全体成员的消息触达方式，只有系统管理员能调整</p>
          </div>
        ) : null}

        {state.kind === "error" ? <p className={styles.errorBanner}>{state.message}</p> : null}

        {state.kind === "ready" ? (
          <div className={styles.layout}>
            <div className={styles.ruleList} role="list" aria-label="通知规则列表（14 个触发事件）">
              {state.rules.map((rule) => {
                const isActive = rule.triggerEvent === selectedEvent;
                const hasSmsUnavailable =
                  rule.channelsInOrder.includes("sms") && state.smsProviderEnv === "none";
                return (
                  <button
                    key={rule.id}
                    type="button"
                    role="listitem"
                    onClick={() => handleSelectRule(rule)}
                    className={`${styles.ruleRow} ${isActive ? styles.ruleRowActive : ""}`}
                    aria-pressed={isActive}
                  >
                    <span className={styles.ruleRowTitle}>{triggerEventLabelOf(rule.triggerEvent)}</span>
                    <span className={styles.ruleRowMeta}>
                      <Badge tone="neutral">{rule.channelsInOrder.map(channelLabelOf).join(" → ")}</Badge>
                      {rule.quietHoursRespected ? null : <Badge tone="warning">无视免打扰</Badge>}
                      {rule.aggregationMode === "daily_digest" ? (
                        <Badge tone="info">每日聚合</Badge>
                      ) : null}
                      {hasSmsUnavailable ? <Badge tone="warning">短信将跳过</Badge> : null}
                    </span>
                  </button>
                );
              })}
            </div>

            {draft ? (
              <form className={styles.form} onSubmit={handleSave}>
                <h2 className={styles.label} style={{ fontSize: 16 }}>
                  {triggerEventLabelOf(draft.triggerEvent as MockNotificationRule["triggerEvent"])}
                </h2>

                <div className={styles.field}>
                  <span className={styles.label}>接收角色</span>
                  <div className={styles.checkboxGroup}>
                    {NOTIFICATION_RECIPIENT_ROLES.map((role) => (
                      <label key={role} className={styles.checkboxLabel}>
                        <input
                          type="checkbox"
                          checked={draft.recipientRoleScope.includes(role)}
                          onChange={() => toggleRole(role)}
                        />
                        {recipientRoleLabelOf(role)}
                      </label>
                    ))}
                  </div>
                </div>

                <div className={styles.field}>
                  <span className={styles.label}>渠道（含顺序，靠前优先尝试）</span>
                  <p className={styles.helperText}>
                    先勾选需要启用的渠道，再用上移/下移调整发送优先顺序；越靠前越先尝试。
                  </p>
                  <div className={styles.channelPicker}>
                    {NOTIFICATION_CHANNEL_NAMES.map((channel) => {
                      const active = draft.channelsInOrder.includes(channel);
                      return (
                        <button
                          type="button"
                          key={channel}
                          onClick={() => toggleChannel(channel)}
                          className={`${styles.channelPickerChip} ${active ? styles.channelPickerChipActive : ""}`}
                          aria-pressed={active}
                        >
                          {channelLabelOf(channel)}
                        </button>
                      );
                    })}
                  </div>

                  {draft.channelsInOrder.length > 0 ? (
                    <div className={styles.channelList} aria-label="渠道发送顺序">
                      {draft.channelsInOrder.map((channel, index) => (
                        <div key={channel} className={styles.channelRow}>
                          <span className={styles.channelHandle} aria-hidden="true">
                            ⠿
                          </span>
                          <span className={styles.channelOrder}>{index + 1}</span>
                          <span className={styles.channelName}>{channelLabelOf(channel)}</span>
                          <span className={styles.channelMoveGroup}>
                            <button
                              type="button"
                              className={styles.moveButton}
                              disabled={index === 0}
                              onClick={() => moveChannel(index, -1)}
                              aria-label={`将${channelLabelOf(channel)}上移`}
                              title="上移"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className={styles.moveButton}
                              disabled={index === draft.channelsInOrder.length - 1}
                              onClick={() => moveChannel(index, 1)}
                              aria-label={`将${channelLabelOf(channel)}下移`}
                              title="下移"
                            >
                              ↓
                            </button>
                          </span>
                          {channel === "sms" ? (
                            <span className={styles.channelRowHint}>
                              <SmsChannelHint smsProviderEnv={state.smsProviderEnv} />
                            </span>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className={styles.helperText}>尚未选择任何渠道</p>
                  )}
                </div>

                <div className={styles.field}>
                  <span className={styles.label}>免打扰时段（{QUIET_HOURS_LABEL}）</span>
                  <label className={styles.checkboxLabel}>
                    <input
                      type="checkbox"
                      checked={draft.quietHoursRespected}
                      onChange={(e) => setQuietHours(e.target.checked)}
                    />
                    遵守免打扰时段（默认开启，勾去后该事件将无视免打扰时段实时发送）
                  </label>
                  {!draft.quietHoursRespected ? (
                    <div className={styles.quietHoursWarning} role="alert">
                      <span aria-hidden="true">⚠</span>
                      <span>
                        该事件将无视免打扰时段（{QUIET_HOURS_LABEL}）实时发送，成员可能在深夜/清晨收到通知，请确认这是预期行为再保存。
                      </span>
                    </div>
                  ) : null}
                </div>

                <div className={styles.field}>
                  <span className={styles.label}>聚合模式</span>
                  <select
                    className={styles.select}
                    value={draft.aggregationMode}
                    onChange={(e) => setAggregationMode(e.target.value as NotificationAggregationMode)}
                  >
                    {NOTIFICATION_AGGREGATION_MODES.map((mode) => (
                      <option key={mode} value={mode}>
                        {aggregationModeLabelOf(mode)}
                      </option>
                    ))}
                  </select>
                  <p className={styles.helperText}>
                    "每日聚合简报"会把该事件的通知合并到每日一次发送，减少打扰；"实时"则立即发送。
                  </p>
                </div>

                {saveError ? (
                  <p className={styles.errorBanner} role="alert">
                    {saveError}
                  </p>
                ) : null}
                {saveMessage ? <p className={styles.messageBanner}>{saveMessage}</p> : null}

                <div className={styles.formActions}>
                  <Button type="submit" variant="primary" disabled={saving}>
                    {saving ? "保存中…" : "保存生效"}
                  </Button>
                </div>
              </form>
            ) : (
              <div className={styles.emptyDetail}>从左侧选择一个触发事件开始配置</div>
            )}
          </div>
        ) : null}
      </section>
    </div>
  );
}

/**
 * sms 渠道的环境态提示 —— 硬约束核心组件：`channelsInOrder` 含 `sms` 但
 * `SMS_PROVIDER=none` 时，必须展示"已配置但当前环境未启用，将自动跳过"，
 * 用 `tone="warning"`（黄色语义），禁止 `tone="danger"`（红色=报错语义），
 * 避免管理员误判为发送失败反复重试/反复联系技术支持（任务卡硬约束原文）。
 */
function SmsChannelHint({
  smsProviderEnv,
}: {
  smsProviderEnv: "none" | "twilio" | "telnyx";
}): React.ReactElement | null {
  if (smsProviderEnv !== "none") return null;
  return (
    <Badge tone="warning">
      已配置但当前环境未启用，将自动跳过
    </Badge>
  );
}
