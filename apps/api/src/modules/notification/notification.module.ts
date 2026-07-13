import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import {
  resolveNotificationDeliveryConfig,
  type NotificationDeliveryConfig,
} from "../../config/external-integrations";
import { FeishuModule } from "../integrations/feishu/feishu.module";
import { ImGatewayModule } from "../im-gateway/im-gateway.module";
import { DingtalkAdapter } from "../im-gateway/dingtalk/dingtalk.adapter";
import { FeishuAdapter } from "../im-gateway/feishu/feishu.adapter";
import type { ImChannelAdapter } from "../im-gateway/im-channel-adapter.interface";
import { WecomAdapter } from "../im-gateway/wecom/wecom.adapter";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { Task } from "../task/entities/task.entity";
import { TaskType } from "../task/entities/task-type.entity";
import { EmailChannel } from "./channels/email/email.channel";
import { ResendHttpClient } from "./channels/email/resend-http.client";
import { ResendWebhookController } from "./channels/email/resend-webhook.controller";
import { ResendWebhookService } from "./channels/email/resend-webhook.service";
import {
  IM_CHANNEL_REGISTRY,
  type ImChannelRegistry,
} from "./channels/im-channel.registry";
import { EMAIL_NOTIFICATION_CHANNEL } from "./channels/notification-channel.interface";
import { EscalationRecord } from "./entities/escalation-record.entity";
import { NotificationRecord } from "./entities/notification-record.entity";
import { NotificationRule } from "./entities/notification-rule.entity";
import { EscalationService } from "./escalation/escalation.service";
import { NotificationController } from "./notification.controller";
import { NotificationService } from "./notification.service";
import { DailyDigestBufferService } from "./quiet-hours/daily-digest-buffer.service";
import { DailyDigestService } from "./quiet-hours/daily-digest.service";
import { QuietHoursService } from "./quiet-hours/quiet-hours.service";
import { RulesEngineService } from "./rules-engine/rules-engine.service";

export const NOTIFICATION_DELIVERY_CONFIG = Symbol("NOTIFICATION_DELIVERY_CONFIG");

@Module({
  imports: [
    TypeOrmModule.forFeature([
      NotificationRule,
      NotificationRecord,
      EscalationRecord,
      Member,
      RoleAssignment,
      ImAccountBinding,
      Task,
      TaskType,
    ]),
    ImGatewayModule,
    FeishuModule,
  ],
  controllers: [NotificationController, ResendWebhookController],
  providers: [
    RulesEngineService,
    QuietHoursService,
    DailyDigestBufferService,
    DailyDigestService,
    EscalationService,
    NotificationService,
    ResendWebhookService,
    {
      provide: NOTIFICATION_DELIVERY_CONFIG,
      useFactory: resolveNotificationDeliveryConfig,
    },
    {
      provide: ResendHttpClient,
      useFactory: (config: NotificationDeliveryConfig): ResendHttpClient =>
        new ResendHttpClient({
          baseUrl: config.resend.baseUrl,
          apiKey: config.resend.apiKey,
          timeoutMs: config.sendTimeoutSeconds * 1_000,
        }),
      inject: [NOTIFICATION_DELIVERY_CONFIG],
    },
    {
      provide: IM_CHANNEL_REGISTRY,
      useFactory: (
        feishu: ImChannelAdapter,
        dingtalk: ImChannelAdapter,
        wecom: ImChannelAdapter,
      ): ImChannelRegistry => ({ feishu, dingtalk, wecom }),
      inject: [FeishuAdapter, DingtalkAdapter, WecomAdapter],
    },
    {
      provide: EMAIL_NOTIFICATION_CHANNEL,
      useFactory: (
        client: ResendHttpClient,
        config: NotificationDeliveryConfig,
      ): EmailChannel => new EmailChannel(client, config.resend.fromEmail),
      inject: [ResendHttpClient, NOTIFICATION_DELIVERY_CONFIG],
    },
  ],
  exports: [
    NotificationService,
    EscalationService,
    FeishuModule,
    NOTIFICATION_DELIVERY_CONFIG,
  ],
})
export class NotificationModule {}
