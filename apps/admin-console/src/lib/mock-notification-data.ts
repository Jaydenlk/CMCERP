// Mock 固定数据 — 对应《数据模型》§11.1 `NotificationRule`，字段集合与
// `apps/api/src/modules/notification/entities/notification-rule.entity.ts`
// 逐字对齐（枚举值直接抄自该文件，不重新发明，避免 mock 与真实后端字面量
// 漂移——同 `mock-contribution-data.ts` 头部注释的既有设计思路，仅供开发态/
// Playwright 验收使用，不接触真实数据库）。
//
// ★ SMS_PROVIDER 环境态（2026-07-10 实现期决策，需在交付记录显式披露）：
// 真实后端 `GET /notification/rules`（`rules-engine.service.ts` `listRules()`）
// 当前只返回 `NotificationRule[]` 裸行，不携带 `SMS_PROVIDER` 环境值——
// `resolveSmsProvider()`（`channels/sms-adapter.interface.ts`）只在
// `notification.service.ts` 实际发送路径内部读取，从未跨越 HTTP 边界。
// 本任务（T38）硬约束要求页面能展示"sms 已配置但当前环境未启用"提示，但
// 前端没有真实数据源可读——本 mock 层新增 `smsProviderEnv` 字段模拟
// `.env.example` 默认值 `SMS_PROVIDER=none`（《架构》§7），页面据此渲染提示。
// 这是 mock 层为满足任务卡硬约束而补的展示层字段，不是真实后端契约的一部分；
// 真实后端接入后，需要后端在 `GET /notification/rules` 响应中补一个同名或
// 等价字段（或新增轻量端点）暴露当前 `SMS_PROVIDER` 值，前端才能读到真实环境
// 态，否则本页面的 sms 提示逻辑将失去数据来源——Phase-2 走查/后续联调必须
// 核对此点，不能假设当前 mock 字段会在真实后端自动出现。
/** 14 个触发事件 —— 逐字抄自 `apps/api/src/modules/notification/entities/notification-rule.entity.ts`，不重新发明。 */
export type NotificationTriggerEvent =
  | "task_dispatched"
  | "task_accepted"
  | "task_due_soon"
  | "task_overdue"
  | "task_review"
  | "task_reassigned"
  | "task_rework"
  | "handoff"
  | "equipment_due"
  | "project_milestone"
  | "recruitment_result"
  | "duty_shift"
  | "daily_digest"
  | "remind_report_to_requester";

export const NOTIFICATION_TRIGGER_EVENTS: readonly NotificationTriggerEvent[] = [
  "task_dispatched",
  "task_accepted",
  "task_due_soon",
  "task_overdue",
  "task_review",
  "task_reassigned",
  "task_rework",
  "handoff",
  "equipment_due",
  "project_milestone",
  "recruitment_result",
  "duty_shift",
  "daily_digest",
  "remind_report_to_requester",
];

export type NotificationRecipientRole =
  | "assignee"
  | "creator"
  | "department_head"
  | "chair"
  | "instructor"
  | "project_leader"
  | "equipment_manager";

export const NOTIFICATION_RECIPIENT_ROLES: readonly NotificationRecipientRole[] = [
  "assignee",
  "creator",
  "department_head",
  "chair",
  "instructor",
  "project_leader",
  "equipment_manager",
];

export type NotificationChannelName = "feishu" | "dingtalk" | "wecom" | "in_app" | "sms" | "email";

export const NOTIFICATION_CHANNEL_NAMES: readonly NotificationChannelName[] = [
  "feishu",
  "dingtalk",
  "wecom",
  "in_app",
  "sms",
  "email",
];

export type NotificationAggregationMode = "realtime" | "daily_digest";

export const NOTIFICATION_AGGREGATION_MODES: readonly NotificationAggregationMode[] = [
  "realtime",
  "daily_digest",
];

/** 触发事件展示文案 — PRD §4.12 触发场景原文措辞，逐条对应 14 个枚举值。 */
const TRIGGER_EVENT_LABEL: Record<NotificationTriggerEvent, string> = {
  task_dispatched: "任务派发",
  task_accepted: "任务接收",
  task_due_soon: "任务临期提醒",
  task_overdue: "任务逾期",
  task_review: "任务审核",
  task_reassigned: "任务改派",
  task_rework: "任务返工",
  handoff: "接力交接",
  equipment_due: "设备到期",
  project_milestone: "项目节点",
  recruitment_result: "招新报名/录取",
  duty_shift: "值班",
  daily_digest: "每日自动日报",
  remind_report_to_requester: "验收通过后提醒创建人回告需求方",
};

export function triggerEventLabelOf(event: NotificationTriggerEvent): string {
  return TRIGGER_EVENT_LABEL[event];
}

/** 收件角色展示文案 — 对应《数据模型》§11.1 `recipientRoleScope`。 */
const RECIPIENT_ROLE_LABEL: Record<NotificationRecipientRole, string> = {
  assignee: "任务承接人",
  creator: "任务创建人",
  department_head: "部长",
  chair: "主席",
  instructor: "指导老师",
  project_leader: "项目组长",
  equipment_manager: "器材管理员",
};

export function recipientRoleLabelOf(role: NotificationRecipientRole): string {
  return RECIPIENT_ROLE_LABEL[role];
}

/** 渠道展示文案 — 对应《数据模型》§11.1 `channelsInOrder`。 */
const CHANNEL_LABEL: Record<NotificationChannelName, string> = {
  feishu: "飞书",
  dingtalk: "钉钉",
  wecom: "企业微信",
  in_app: "站内信",
  sms: "短信",
  email: "邮件",
};

export function channelLabelOf(channel: NotificationChannelName): string {
  return CHANNEL_LABEL[channel];
}

/** 聚合模式展示文案 — 对应《数据模型》§11.1 `aggregationMode`。 */
const AGGREGATION_MODE_LABEL: Record<NotificationAggregationMode, string> = {
  realtime: "实时",
  daily_digest: "每日聚合简报",
};

export function aggregationModeLabelOf(mode: NotificationAggregationMode): string {
  return AGGREGATION_MODE_LABEL[mode];
}

export interface MockNotificationRule {
  id: string;
  triggerEvent: NotificationTriggerEvent;
  recipientRoleScope: NotificationRecipientRole[];
  channelsInOrder: NotificationChannelName[];
  quietHoursRespected: boolean;
  aggregationMode: NotificationAggregationMode;
  updatedAt: string;
}

/**
 * 14 个触发事件各配一条初始生效规则（唯一索引语义：同一事件仅一条规则，
 * 《数据模型》§11.1）。渠道顺序/收件角色按 PRD §4.12 触发场景描述给出
 * 合理默认值，其中 `task_dispatched`/`task_overdue`/`recruitment_result`
 * 三条 `channelsInOrder` 含 `sms`（呼应 PRD §4.12"短信触发规则"：任务超时
 * 升级、招新报名结果/录取），供页面演示"sms 已配置但当前环境未启用"提示。
 */
export const MOCK_NOTIFICATION_RULES: MockNotificationRule[] = [
  {
    id: "rule-task_dispatched",
    triggerEvent: "task_dispatched",
    recipientRoleScope: ["assignee"],
    channelsInOrder: ["feishu", "in_app"],
    quietHoursRespected: true,
    aggregationMode: "realtime",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-task_accepted",
    triggerEvent: "task_accepted",
    recipientRoleScope: ["creator"],
    channelsInOrder: ["in_app"],
    quietHoursRespected: true,
    aggregationMode: "realtime",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-task_due_soon",
    triggerEvent: "task_due_soon",
    recipientRoleScope: ["assignee", "department_head"],
    channelsInOrder: ["feishu", "in_app"],
    quietHoursRespected: true,
    aggregationMode: "realtime",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-task_overdue",
    triggerEvent: "task_overdue",
    recipientRoleScope: ["assignee", "department_head"],
    channelsInOrder: ["feishu", "in_app", "sms", "email"],
    quietHoursRespected: false,
    aggregationMode: "realtime",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-task_review",
    triggerEvent: "task_review",
    recipientRoleScope: ["department_head"],
    channelsInOrder: ["feishu", "in_app"],
    quietHoursRespected: true,
    aggregationMode: "realtime",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-task_reassigned",
    triggerEvent: "task_reassigned",
    recipientRoleScope: ["assignee"],
    channelsInOrder: ["feishu", "in_app"],
    quietHoursRespected: true,
    aggregationMode: "realtime",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-task_rework",
    triggerEvent: "task_rework",
    recipientRoleScope: ["assignee"],
    channelsInOrder: ["feishu", "in_app"],
    quietHoursRespected: true,
    aggregationMode: "realtime",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-handoff",
    triggerEvent: "handoff",
    recipientRoleScope: ["assignee"],
    channelsInOrder: ["feishu", "in_app"],
    quietHoursRespected: true,
    aggregationMode: "realtime",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-equipment_due",
    triggerEvent: "equipment_due",
    recipientRoleScope: ["equipment_manager"],
    channelsInOrder: ["feishu", "in_app"],
    quietHoursRespected: true,
    aggregationMode: "daily_digest",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-project_milestone",
    triggerEvent: "project_milestone",
    recipientRoleScope: ["project_leader", "department_head"],
    channelsInOrder: ["feishu", "in_app"],
    quietHoursRespected: true,
    aggregationMode: "realtime",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-recruitment_result",
    triggerEvent: "recruitment_result",
    recipientRoleScope: ["creator"],
    channelsInOrder: ["email", "sms"],
    quietHoursRespected: true,
    aggregationMode: "realtime",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-duty_shift",
    triggerEvent: "duty_shift",
    recipientRoleScope: ["assignee"],
    channelsInOrder: ["feishu", "in_app"],
    quietHoursRespected: true,
    aggregationMode: "daily_digest",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-daily_digest",
    triggerEvent: "daily_digest",
    recipientRoleScope: ["department_head", "chair", "instructor"],
    channelsInOrder: ["feishu"],
    quietHoursRespected: true,
    aggregationMode: "daily_digest",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "rule-remind_report_to_requester",
    triggerEvent: "remind_report_to_requester",
    recipientRoleScope: ["creator"],
    channelsInOrder: ["feishu", "in_app"],
    quietHoursRespected: true,
    aggregationMode: "realtime",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

/**
 * 短信服务商环境态 mock（见文件头注释"SMS_PROVIDER 环境态"一节）——固定为
 * `.env.example` 默认值 `none`，页面据此判断 `channelsInOrder` 含 `sms` 时
 * 是否展示"已配置但当前环境未启用"提示。
 */
export const MOCK_SMS_PROVIDER_ENV: "none" | "twilio" | "telnyx" = "none";

/** 免打扰时段展示文案 — 用户已拍板 22:00-08:00（任务派工原文）。 */
export const QUIET_HOURS_LABEL = "22:00–08:00";
