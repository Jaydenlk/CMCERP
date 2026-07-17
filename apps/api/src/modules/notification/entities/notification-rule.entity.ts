// `NotificationRule`（通知规则，后台可配置）实体 — 《数据模型》§11.1。
//
// trap-5 提示（《任务卡》§0.3）：本文件 `NotificationChannelName` 取值集合
// （feishu/dingtalk/wecom/in_app/sms/email）比 `ImAccountBinding.imChannel`/
// `ConversationSession.imChannel`（仅 feishu/dingtalk/wecom）多出
// in_app/sms/email 三项，禁止与后者共享同一 TS enum 定义（`im-gateway/
// im-channel-adapter.interface.ts` 的 `ImChannelName` 是独立类型，本文件
// 不 import 它、也不被它 import）。
//
// 红线核对（《架构》§3.2/§3.6）：本文件与本模块其余文件一律只依赖
// `ImChannelAdapter` 接口类型（`im-gateway/im-channel-adapter.interface.ts`），
// 不 import 飞书官方 Node SDK 包的任何类型（SDK 泄露扫描见交付报告"证据表"）。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/**
 * 14 个触发事件，逐字对齐《数据模型》§11.1 原文枚举值，禁止执行期新增/
 * 改写字面量（唯一索引：同一事件仅一条生效规则）。
 */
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
  | "remind_report_to_requester"
  | "task_sync_incident"
  | "task_sync_report";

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
  "task_sync_incident",
  "task_sync_report",
];

/**
 * 收件角色范围 — 《数据模型》§11.1 原文仅举例"如 `department_head`/
 * `assignee`"，未给出闭集清单。本文件据 PRD 角色体系（`Member.baseRole`
 * 四值 + `RoleAssignment.roleType` 三值）补全为闭集，供规则引擎
 * `resolveRecipients()` 消费；若后续任务发现遗漏角色场景，需在本文件追加
 * 并同步补迁移，不得在业务代码里另开旁路枚举（呼应开发原则第2条"最简"与
 * trap-1"禁止发明通用工具绕过唯一定义处"的同类精神）。
 */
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

/** trap-5：本枚举独立于 `ImChannelName`，见文件头注释。 */
export type NotificationChannelName =
  | "feishu"
  | "dingtalk"
  | "wecom"
  | "in_app"
  | "sms"
  | "email";

export const NOTIFICATION_CHANNEL_NAMES: readonly NotificationChannelName[] = [
  "feishu",
  "dingtalk",
  "wecom",
  "in_app",
  "sms",
  "email",
];

export type NotificationAggregationMode = "realtime" | "daily_digest";

export const NOTIFICATION_AGGREGATION_MODES: readonly NotificationAggregationMode[] =
  ["realtime", "daily_digest"];

@Entity("notification_rules")
export class NotificationRule {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Index("idx_notification_rules_trigger_event", { unique: true })
  @Column({
    type: "enum",
    enum: NOTIFICATION_TRIGGER_EVENTS,
    enumName: "notification_trigger_event_enum",
  })
  triggerEvent!: NotificationTriggerEvent;

  @Column({
    type: "enum",
    enum: NOTIFICATION_RECIPIENT_ROLES,
    enumName: "notification_recipient_role_enum",
    array: true,
  })
  recipientRoleScope!: NotificationRecipientRole[];

  @Column({
    type: "enum",
    enum: NOTIFICATION_CHANNEL_NAMES,
    enumName: "notification_channel_name_enum",
    array: true,
  })
  channelsInOrder!: NotificationChannelName[];

  @Column({ type: "boolean", default: true })
  quietHoursRespected!: boolean;

  @Column({
    type: "enum",
    enum: NOTIFICATION_AGGREGATION_MODES,
    enumName: "notification_aggregation_mode_enum",
  })
  aggregationMode!: NotificationAggregationMode;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
