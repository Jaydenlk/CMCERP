// `NotificationChannel` 接口 — 《架构》§3.4 判据原文："`notification/channels/
// email/` 实现统一的 `NotificationChannel` 接口（与短信、IM 渠道同构，见
// §3.6）"。本任务（T34）只建这份抽象供 T35（Resend 邮件通道）实现落地
// （《任务卡》T35 step1 明确要求"`NotificationChannel` 接口实现
// `send(to, subject, body)`"，本文件即该契约的落点），真实 Resend SDK
// 接入留 T35。
export interface NotificationChannelSendRequest {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly idempotencyKey: string;
  readonly signal?: AbortSignal;
}

export interface NotificationChannelSendResult {
  readonly success: boolean;
  readonly messageId?: string;
  readonly errorCode?: string;
}

export interface NotificationChannel {
  send(request: NotificationChannelSendRequest): Promise<NotificationChannelSendResult>;
}

export const EMAIL_NOTIFICATION_CHANNEL = Symbol("EMAIL_NOTIFICATION_CHANNEL");
