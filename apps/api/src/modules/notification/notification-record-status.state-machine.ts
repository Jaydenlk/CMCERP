// `NotificationRecord.status` 状态机守卫 — 唯一状态写入入口（《数据模型》
// §11.2.1 / trap-1：本文件仅负责 `NotificationRecord.status`，禁止被
// `Task`/`Member`/`Equipment`/... 等其余实体状态机复用，也禁止抽成通用
// `setStatus()` 工具函数跨实体复用）。
//
// 状态图（《数据模型》§11.2.1 原文）：
//   pending --发送--> sent --渠道回执--> delivered
//   pending/sent --发送失败或超时(默认10s)--> failed
//   failed（channel='sms' 时）--自动同事务重投--> 生成新记录
//     channel='email', status='pending', fallbackFromRecordId=本记录
//
// 本文件的 `escalated_to_email` 目标状态对应"原短信记录已触发降级"这一
// 语义标记（区别于"纯失败且无降级"的 `failed` 终态）：降级动作本身产生的是
// 一条*新* `NotificationRecord`（`channel='email'`），而不是把原记录的
// `channel` 改写为 email；原 sms 记录随后从 `failed` 迁移到
// `escalated_to_email`，仅作为"这条失败已被处理/已降级"的标记态，其
// `channel` 字段本身保持不变（仍是 `sms`）。不变量校验见下方
// `assertNotificationRecordFallbackInvariant()`。
import { NotificationRecordStatus } from "./entities/notification-record.entity";
import { NotificationChannelName } from "./entities/notification-rule.entity";

const LEGAL_TRANSITIONS: Readonly<
  Record<NotificationRecordStatus, readonly NotificationRecordStatus[]>
> = {
  pending: ["processing", "sent", "failed"],
  processing: ["pending", "sent", "failed"],
  sent: ["delivered", "failed"],
  delivered: [],
  failed: ["escalated_to_email"],
  escalated_to_email: [],
};

export class IllegalNotificationRecordStatusTransitionError extends Error {
  constructor(from: NotificationRecordStatus, to: NotificationRecordStatus) {
    super(`NotificationRecord.status 非法迁移：${from} -> ${to}`);
    this.name = "IllegalNotificationRecordStatusTransitionError";
  }
}

export class NotificationRecordInvariantViolationError extends Error {
  constructor(reason: string) {
    super(`NotificationRecord 不变量违反：${reason}`);
    this.name = "NotificationRecordInvariantViolationError";
  }
}

/**
 * 校验并返回迁移后的状态——**唯一**状态写入入口，其余代码不得直写
 * `status` 枚举值绕过本函数。
 *
 * @throws IllegalNotificationRecordStatusTransitionError 非法迁移。
 */
export function transitionNotificationRecordStatus(
  from: NotificationRecordStatus,
  to: NotificationRecordStatus,
): NotificationRecordStatus {
  if (!LEGAL_TRANSITIONS[from].includes(to)) {
    throw new IllegalNotificationRecordStatusTransitionError(from, to);
  }
  return to;
}

/**
 * 判据（《数据模型》§11.2.1 判据原文，机械可判定）：`status='escalated_to_email'`
 * 的记录，`channel` 必须为 `sms`（仅短信降级场景才会迁入本状态）。
 */
export function assertNotificationRecordFallbackInvariant(record: {
  status: NotificationRecordStatus;
  channel: NotificationChannelName;
}): void {
  if (record.status === "escalated_to_email" && record.channel !== "sms") {
    throw new NotificationRecordInvariantViolationError(
      `status='escalated_to_email' 但 channel=${record.channel}（要求 channel='sms'）`,
    );
  }
  if (record.status === "failed" && !record.channel) {
    throw new NotificationRecordInvariantViolationError(
      "status='failed' 但 channel 为空",
    );
  }
}
