// `notification/` 模块装配 — 与 `task/`/`org/`/`privacy/` 同样的接入约定
// （见 `../task/task.module.ts` 头部注释）：本任务**刻意未**把
// `NotificationModule` 注册进 `apps/api/src/app.module.ts`（《任务卡》
// worktree 纪律"app.module.ts/package.json 零改动"）。`NotificationModule`
// 本文件内是完整、可独立编译的产物；`notification.spec.ts` 用
// `Test.createTestingModule({ controllers, providers })` 直接装配，同
// `task.spec.ts`/`org.spec.ts` 既有模式，不需要真实 DB/Redis。
//
// 渠道适配器接线（唯一允许引用 `im-gateway/` 具体适配器类的文件——见
// `channels/im-channel.registry.ts` 头部注释"组合根"说明）：`ImGatewayModule`
// 导出 `FeishuAdapter`（T08）、`DingtalkAdapter`/`WecomAdapter`（T37，
// 落地后由本卡接线补齐，同 feishu 同款 useFactory+inject 模式）；
// `SmsAdapter`（sms）当前未绑定任何真实实现
// （留 T36），对应 DI token 不提供 provider，`@Optional()` 注入侧
// （`notification.service.ts`）将拿到 `undefined`，由渠道可达性判断
// （`resolveChannelTarget()`）自然处理为"跳过"。
//
// `NotificationChannel`（email，T35 本任务落地）**已**绑定真实实现
// `EmailChannel`（`channels/email/email.channel.ts`），构造依赖走
// `RESEND_API_KEY`/`RESEND_FROM_EMAIL`（《架构》§7）+ `ResendSdkClient`
// （真实发信 SDK 的薄封装，见该文件头部注释"即插即用"说明）。
// `RESEND_API_KEY` 未配置时下方 factory 仍构造一个可用的 `EmailChannel`
// 实例（其内部 `ResendSdkClient` 只在真正调用 `.send()` 时才会尝试解析
// `resend` 包/发起真实请求），装配期不会因"provider 缺失"报错；真实发信
// 成功与否由 `EmailChannel.send()` 返回的 `success` 字段体现。
import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { ImGatewayModule } from "../im-gateway/im-gateway.module";
import { FeishuAdapter } from "../im-gateway/feishu/feishu.adapter";
import { DingtalkAdapter } from "../im-gateway/dingtalk/dingtalk.adapter";
import { WecomAdapter } from "../im-gateway/wecom/wecom.adapter";
import type { ImChannelAdapter } from "../im-gateway/im-channel-adapter.interface";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { Task } from "../task/entities/task.entity";
import { TaskType } from "../task/entities/task-type.entity";
import { NotificationRule } from "./entities/notification-rule.entity";
import { NotificationRecord } from "./entities/notification-record.entity";
import { EscalationRecord } from "./entities/escalation-record.entity";
import { RulesEngineService } from "./rules-engine/rules-engine.service";
import { QuietHoursService } from "./quiet-hours/quiet-hours.service";
import { DailyDigestBufferService } from "./quiet-hours/daily-digest-buffer.service";
import { DailyDigestService } from "./quiet-hours/daily-digest.service";
import { EscalationService } from "./escalation/escalation.service";
import { IM_CHANNEL_REGISTRY, ImChannelRegistry } from "./channels/im-channel.registry";
import { EMAIL_NOTIFICATION_CHANNEL } from "./channels/notification-channel.interface";
import { EmailChannel } from "./channels/email/email.channel";
import { ResendSdkClient } from "./channels/email/resend-sdk.client";
import { ResendWebhookService } from "./channels/email/resend-webhook.service";
import { ResendWebhookController } from "./channels/email/resend-webhook.controller";
import { NotificationService } from "./notification.service";
import { NotificationController } from "./notification.controller";

/** 《架构》§7 默认值兜底：`RESEND_FROM_EMAIL` 未配置时的占位发信地址。 */
const DEFAULT_FROM_EMAIL = "notify@example.com";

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
      provide: IM_CHANNEL_REGISTRY,
      useFactory: (
        feishu: ImChannelAdapter,
        dingtalk: ImChannelAdapter,
        wecom: ImChannelAdapter,
      ): ImChannelRegistry => ({
        feishu,
        dingtalk,
        wecom,
      }),
      inject: [FeishuAdapter, DingtalkAdapter, WecomAdapter],
    },
    {
      provide: EMAIL_NOTIFICATION_CHANNEL,
      useFactory: (): EmailChannel => {
        const apiKey = process.env.RESEND_API_KEY ?? "";
        const fromEmail = process.env.RESEND_FROM_EMAIL ?? DEFAULT_FROM_EMAIL;
        return new EmailChannel(new ResendSdkClient(apiKey), fromEmail);
      },
    },
  ],
  exports: [NotificationService, EscalationService],
})
export class NotificationModule {}
