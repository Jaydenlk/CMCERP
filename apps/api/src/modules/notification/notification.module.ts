import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import {
  resolveNotificationEmailDeliveryConfig,
  resolveNotificationFeishuDeliveryConfig,
  resolveNotificationDeliveryRuntimeConfig,
  resolveAnnouncementDeliveryRuntimeConfig,
  type NotificationDeliveryRuntimeConfig,
  type AnnouncementDeliveryRuntimeConfig,
} from "../../config/external-integrations";
import { FeishuAuthClient } from "../integrations/feishu/feishu-auth.client";
import { FeishuMessageClient } from "../integrations/feishu/feishu-message.client";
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
  resolveSmsProvider,
  SMS_ADAPTER,
  type SmsAdapter,
} from "./channels/sms-adapter.interface";
import {
  IM_CHANNEL_REGISTRY,
  type ImChannelRegistry,
} from "./channels/im-channel.registry";
import { EscalationRecord } from "./entities/escalation-record.entity";
import { NotificationRecord } from "./entities/notification-record.entity";
import { NotificationRule } from "./entities/notification-rule.entity";
import { AnnouncementDeliveryAttempt } from "./entities/announcement-delivery-attempt.entity";
import { AnnouncementInAppNotification } from "./entities/announcement-in-app-notification.entity";
import { Announcement } from "../announcement/entities/announcement.entity";
import { AnnouncementRevision } from "../announcement/entities/announcement-revision.entity";
import { AnnouncementPublication } from "../announcement/entities/announcement-publication.entity";
import { AnnouncementRecipient } from "../announcement/entities/announcement-recipient.entity";
import { AnnouncementDeliveryStore } from "./announcement-delivery/announcement-delivery.store";
import { AnnouncementFeishuDispatcher } from "./announcement-delivery/announcement-feishu.dispatcher";
import { AnnouncementInAppDispatcher } from "./announcement-delivery/announcement-in-app.dispatcher";
import { AnnouncementDeliveryRecoveryService } from "./announcement-delivery/announcement-delivery-recovery.service";
import { AnnouncementDeliveryStatsService } from "./announcement-delivery/announcement-delivery-stats.service";
import { EscalationService } from "./escalation/escalation.service";
import { NotificationController } from "./notification.controller";
import {
  NotificationDeliveryService,
  type NotificationDeliveryProviderChannels,
} from "./notification-delivery.service";
import { NotificationRequiredDeliveryExecutor } from "./notification-required-delivery.executor";
import { NotificationRequiredDeliveryRecoveryService } from "./notification-required-delivery-recovery.service";
import { NotificationRequiredDeliveryStore } from "./notification-required-delivery.store";
import { NotificationService } from "./notification.service";
import { DailyDigestBufferService } from "./quiet-hours/daily-digest-buffer.service";
import { DailyDigestService } from "./quiet-hours/daily-digest.service";
import { QuietHoursService } from "./quiet-hours/quiet-hours.service";
import { RulesEngineService } from "./rules-engine/rules-engine.service";

export const NOTIFICATION_DELIVERY_RUNTIME_CONFIG = Symbol(
  "NOTIFICATION_DELIVERY_RUNTIME_CONFIG",
);
export const NOTIFICATION_DELIVERY_PROVIDER_CHANNELS = Symbol(
  "NOTIFICATION_DELIVERY_PROVIDER_CHANNELS",
);
/** ANN-2 独立 DI token（第 7 节固定接口契约：不共享 NOTIFICATION_DELIVERY_RUNTIME_CONFIG）。 */
export const ANNOUNCEMENT_DELIVERY_RUNTIME_CONFIG = Symbol(
  "ANNOUNCEMENT_DELIVERY_RUNTIME_CONFIG",
);

export function createLazyProviderChannels(
  env: NodeJS.ProcessEnv,
): NotificationDeliveryProviderChannels {
  let email: EmailChannel | undefined;
  let feishu: FeishuMessageClient | undefined;
  const loadEmail = () => {
    if (email) return email;
    const config = resolveNotificationEmailDeliveryConfig(env);
    const runtime = resolveNotificationDeliveryRuntimeConfig(env);
    email = new EmailChannel(
      new ResendHttpClient({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        timeoutMs: runtime.sendTimeoutSeconds * 1_000,
      }),
      config.fromEmail,
    );
    return email;
  };
  const loadFeishu = () => {
    if (feishu) return feishu;
    const config = resolveNotificationFeishuDeliveryConfig(env);
    const runtime = resolveNotificationDeliveryRuntimeConfig(env);
    const auth = new FeishuAuthClient({
      baseUrl: config.baseUrl,
      appId: config.appId,
      appSecret: config.appSecret,
      timeoutMs: runtime.sendTimeoutSeconds * 1_000,
    });
    feishu = new FeishuMessageClient({
      baseUrl: config.baseUrl,
      auth,
      timeoutMs: runtime.sendTimeoutSeconds * 1_000,
    });
    return feishu;
  };
  return Object.freeze({
    email: loadEmail,
    feishu: loadFeishu,
  });
}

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
      AnnouncementDeliveryAttempt,
      AnnouncementInAppNotification,
      Announcement,
      AnnouncementRevision,
      AnnouncementPublication,
      AnnouncementRecipient,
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
    ResendWebhookService,
    {
      provide: NOTIFICATION_DELIVERY_RUNTIME_CONFIG,
      useFactory: resolveNotificationDeliveryRuntimeConfig,
    },
    {
      provide: NOTIFICATION_DELIVERY_PROVIDER_CHANNELS,
      useFactory: (): NotificationDeliveryProviderChannels =>
        createLazyProviderChannels(process.env),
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
      provide: NotificationRequiredDeliveryStore,
      useFactory: (
        dataSource: DataSource,
        config: NotificationDeliveryRuntimeConfig,
      ): NotificationRequiredDeliveryStore =>
        new NotificationRequiredDeliveryStore(dataSource, {
          claimLeaseSeconds: config.deliveryLeaseSeconds,
          sendTimeoutSeconds: config.sendTimeoutSeconds,
        }),
      inject: [DataSource, NOTIFICATION_DELIVERY_RUNTIME_CONFIG],
    },
    {
      provide: NotificationDeliveryService,
      useFactory: (
        dataSource: DataSource,
        imChannels: ImChannelRegistry,
        smsAdapter: SmsAdapter | undefined,
        providerChannels: NotificationDeliveryProviderChannels,
        store: NotificationRequiredDeliveryStore,
        config: NotificationDeliveryRuntimeConfig,
      ): NotificationDeliveryService =>
        new NotificationDeliveryService(
          dataSource.getRepository(NotificationRecord),
          dataSource.getRepository(Member),
          dataSource.getRepository(ImAccountBinding),
          imChannels,
          smsAdapter,
          providerChannels,
          store,
          {
            sendTimeoutSeconds: config.sendTimeoutSeconds,
            smsEnabled: () => resolveSmsProvider() !== "none",
          },
        ),
      inject: [
        DataSource,
        IM_CHANNEL_REGISTRY,
        { token: SMS_ADAPTER, optional: true },
        NOTIFICATION_DELIVERY_PROVIDER_CHANNELS,
        NotificationRequiredDeliveryStore,
        NOTIFICATION_DELIVERY_RUNTIME_CONFIG,
      ],
    },
    {
      provide: NotificationRequiredDeliveryExecutor,
      useFactory: (
        store: NotificationRequiredDeliveryStore,
        delivery: NotificationDeliveryService,
        config: NotificationDeliveryRuntimeConfig,
      ): NotificationRequiredDeliveryExecutor =>
        new NotificationRequiredDeliveryExecutor(store, delivery, {
          sendTimeoutSeconds: config.sendTimeoutSeconds,
        }),
      inject: [
        NotificationRequiredDeliveryStore,
        NotificationDeliveryService,
        NOTIFICATION_DELIVERY_RUNTIME_CONFIG,
      ],
    },
    {
      provide: NotificationRequiredDeliveryRecoveryService,
      useFactory: (
        store: NotificationRequiredDeliveryStore,
        executor: NotificationRequiredDeliveryExecutor,
        config: NotificationDeliveryRuntimeConfig,
      ): NotificationRequiredDeliveryRecoveryService =>
        new NotificationRequiredDeliveryRecoveryService(store, executor, {
          recoveryIntervalSeconds: config.recoveryIntervalSeconds,
          recoveryBatchSize: config.recoveryBatchSize,
        }),
      inject: [
        NotificationRequiredDeliveryStore,
        NotificationRequiredDeliveryExecutor,
        NOTIFICATION_DELIVERY_RUNTIME_CONFIG,
      ],
    },
    NotificationService,
    // ANN-2 公告投递子系统装配（docs/17d §7：独立 DI token、独立 env 前缀
    // `ANN2_*`，不共享既有 NOTIFICATION_DELIVERY_RUNTIME_CONFIG）。
    {
      provide: ANNOUNCEMENT_DELIVERY_RUNTIME_CONFIG,
      useFactory: resolveAnnouncementDeliveryRuntimeConfig,
    },
    {
      provide: AnnouncementDeliveryStore,
      useFactory: (
        dataSource: DataSource,
        config: AnnouncementDeliveryRuntimeConfig,
      ): AnnouncementDeliveryStore =>
        new AnnouncementDeliveryStore(dataSource, {
          claimLeaseSeconds: config.claimLeaseSeconds,
          waitingBindingRecheckSeconds: config.waitingBindingRecheckSeconds,
        }),
      inject: [DataSource, ANNOUNCEMENT_DELIVERY_RUNTIME_CONFIG],
    },
    {
      provide: AnnouncementFeishuDispatcher,
      useFactory: (
        dataSource: DataSource,
        store: AnnouncementDeliveryStore,
        feishuAdapter: ImChannelAdapter,
      ): AnnouncementFeishuDispatcher =>
        new AnnouncementFeishuDispatcher(dataSource, store, feishuAdapter),
      inject: [DataSource, AnnouncementDeliveryStore, FeishuAdapter],
    },
    {
      provide: AnnouncementInAppDispatcher,
      useFactory: (
        dataSource: DataSource,
        store: AnnouncementDeliveryStore,
      ): AnnouncementInAppDispatcher => new AnnouncementInAppDispatcher(dataSource, store),
      inject: [DataSource, AnnouncementDeliveryStore],
    },
    {
      provide: AnnouncementDeliveryRecoveryService,
      useFactory: (
        dataSource: DataSource,
        store: AnnouncementDeliveryStore,
        feishuDispatcher: AnnouncementFeishuDispatcher,
        inAppDispatcher: AnnouncementInAppDispatcher,
        config: AnnouncementDeliveryRuntimeConfig,
      ): AnnouncementDeliveryRecoveryService =>
        new AnnouncementDeliveryRecoveryService(dataSource, store, feishuDispatcher, inAppDispatcher, {
          recoveryIntervalSeconds: config.recoveryIntervalSeconds,
          recoveryBatchSize: config.recoveryBatchSize,
          deliveryExpiryHours: config.deliveryExpiryHours,
        }),
      inject: [
        DataSource,
        AnnouncementDeliveryStore,
        AnnouncementFeishuDispatcher,
        AnnouncementInAppDispatcher,
        ANNOUNCEMENT_DELIVERY_RUNTIME_CONFIG,
      ],
    },
    AnnouncementDeliveryStatsService,
  ],
  exports: [
    NotificationService,
    EscalationService,
    FeishuModule,
    NOTIFICATION_DELIVERY_RUNTIME_CONFIG,
    AnnouncementDeliveryStatsService,
  ],
})
export class NotificationModule {}
