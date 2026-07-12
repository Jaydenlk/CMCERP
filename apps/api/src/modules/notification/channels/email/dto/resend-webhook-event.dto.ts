// `POST /webhooks/resend/events` 请求体 — 《接口设计》§5.4 原文列出的事件
// 类型：`email.sent`/`email.delivered`/`email.bounced`/`email.complained`。
// Resend 官方回执 payload 结构以 `data.email_id` 关联发信时返回的
// `messageId`（见 `../email.channel.ts` `send()` 返回的 `NotificationChannelSendResult.messageId`
// 即为 Resend `emails.send()` 响应的 `id`，与本 DTO `data.email_id` 是
// 同一个值，用于回执反查 `NotificationRecord`）。
import { IsIn, IsObject, IsOptional, IsString } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export const RESEND_WEBHOOK_EVENT_TYPES = [
  "email.sent",
  "email.delivered",
  "email.bounced",
  "email.complained",
] as const;

export type ResendWebhookEventType = (typeof RESEND_WEBHOOK_EVENT_TYPES)[number];

export class ResendWebhookEventDataDto {
  @ApiProperty({ type: String })
  @IsString()
  email_id!: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  reason?: string;
}

export class ResendWebhookEventDto {
  @ApiProperty({ enum: RESEND_WEBHOOK_EVENT_TYPES })
  @IsIn(RESEND_WEBHOOK_EVENT_TYPES)
  type!: ResendWebhookEventType;

  @ApiProperty({ type: ResendWebhookEventDataDto })
  @IsObject()
  data!: ResendWebhookEventDataDto;
}
