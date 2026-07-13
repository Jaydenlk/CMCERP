import type { Repository } from "typeorm";
import type { ImChannelAdapter } from "../im-gateway/im-channel-adapter.interface";
import type { FeishuMessageClient } from "../integrations/feishu/feishu-message.client";
import { FeishuMessageError } from "../integrations/feishu/feishu-message.client";
import type { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import type { Member } from "../org/entities/member.entity";
import type { NotificationChannel } from "./channels/notification-channel.interface";
import type { ImChannelRegistry } from "./channels/im-channel.registry";
import type { SmsAdapter } from "./channels/sms-adapter.interface";
import type { NotificationRecord } from "./entities/notification-record.entity";
import type { NotificationChannelName } from "./entities/notification-rule.entity";
import {
  parseIncidentDeduplicationKeyPrefix,
  providerIdempotencyKey,
} from "./notification-delivery.contracts";
import {
  transitionNotificationRecordStatus,
} from "./notification-record-status.state-machine";
import type {
  NotificationRequiredDeliveryDispatcher,
  RequiredDeliveryDispatchResult,
} from "./notification-required-delivery.executor";
import type {
  PrepareRequiredDeliveriesInput,
  RequiredDeliveryClaim,
  RequiredDeliveryIdentity,
} from "./notification-required-delivery.store";

export interface NotificationDeliveryProviderChannels {
  email(): NotificationChannel;
  feishu(): FeishuMessageClient;
}

export interface NotificationFallbackDeliveryInput {
  readonly ruleId: string;
  readonly recipientMemberId: string;
  readonly channelsInOrder: readonly NotificationChannelName[];
  readonly content: string;
}

export interface NotificationDeliveryServiceConfig {
  readonly sendTimeoutSeconds?: number;
  readonly smsEnabled?: boolean | (() => boolean);
}

export interface NotificationRequiredDeliveryPreparer {
  prepareRequiredDeliveries(
    input: PrepareRequiredDeliveriesInput,
  ): Promise<readonly [RequiredDeliveryIdentity, RequiredDeliveryIdentity]>;
}

interface ChannelResolution {
  readonly available: boolean;
  readonly target?: string;
  readonly email?: NotificationChannel;
}

interface ChannelSendResult {
  readonly success: boolean;
  readonly errorCode?: string;
  readonly messageId?: string;
}

function safeFailureCode(value: string | undefined): string {
  return value && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/u.test(value)
    ? value
    : "SEND_FAILED";
}

function safeProviderMessageId(value: string | undefined): string | null {
  return value &&
    value.length <= 255 &&
    /^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(value) &&
    !/^(?:authorization|bearer|api[_-]?key|token|secret)(?:[_-]|$)/iu.test(value)
    ? value
    : null;
}

function timeoutMilliseconds(value: number | undefined): number {
  const seconds = value ?? 10;
  if (!Number.isSafeInteger(seconds) || seconds < 5 || seconds > 30) {
    throw new Error("Notification fallback send timeout is invalid");
  }
  return seconds * 1_000;
}

export class NotificationDeliveryService
  implements NotificationRequiredDeliveryDispatcher
{
  private readonly sendTimeoutMs: number;
  private readonly isSmsEnabled: () => boolean;

  constructor(
    private readonly recordRepo: Repository<NotificationRecord>,
    private readonly memberRepo: Repository<Member>,
    private readonly imBindingRepo: Repository<ImAccountBinding>,
    private readonly imChannels: ImChannelRegistry,
    private readonly smsAdapter: SmsAdapter | undefined,
    private readonly providerChannels: NotificationDeliveryProviderChannels,
    private readonly requiredStore: NotificationRequiredDeliveryPreparer,
    config: NotificationDeliveryServiceConfig = {},
  ) {
    this.sendTimeoutMs = timeoutMilliseconds(config.sendTimeoutSeconds);
    const smsEnabled = config.smsEnabled;
    this.isSmsEnabled =
      typeof smsEnabled === "function"
        ? smsEnabled
        : () => smsEnabled ?? false;
  }

  async deliverFallback(
    input: NotificationFallbackDeliveryInput,
  ): Promise<NotificationRecord[]> {
    for (const channel of input.channelsInOrder) {
      const resolution = await this.resolveFallbackTarget(
        channel,
        input.recipientMemberId,
      );
      if (!resolution.available) continue;

      const record = await this.persistThenSendFallback(
        input,
        channel,
        resolution,
      );
      if (channel === "sms" && record.status === "failed") {
        const fallback = await this.fallbackSmsToEmail(input, record);
        return [record, fallback];
      }
      return [record];
    }

    const failed = await this.recordRepo.save(
      this.recordRepo.create({
        ruleId: input.ruleId,
        recipientMemberId: input.recipientMemberId,
        channel: input.channelsInOrder[0],
        content: input.content,
        deliveryMode: "fallback",
        status: "failed",
        failureReason: "NO_AVAILABLE_CHANNEL",
      }),
    );
    return [failed];
  }

  createQuietHoursPending(
    input: Omit<NotificationFallbackDeliveryInput, "channelsInOrder"> & {
      readonly channel: NotificationChannelName;
    },
  ): Promise<NotificationRecord> {
    return this.recordRepo.save(
      this.recordRepo.create({
        ruleId: input.ruleId,
        recipientMemberId: input.recipientMemberId,
        channel: input.channel,
        content: input.content,
        deliveryMode: "fallback",
        status: "pending",
      }),
    );
  }

  async deliverExistingFallback(
    record: NotificationRecord,
  ): Promise<NotificationRecord> {
    if (record.deliveryMode !== "fallback" || record.status !== "pending") {
      throw new Error("Only pending fallback notifications can be flushed");
    }
    const resolution = await this.resolveFallbackTarget(
      record.channel,
      record.recipientMemberId,
    );
    if (!resolution.available) {
      return this.settleFallback(record, {
        success: false,
        errorCode: "NO_AVAILABLE_CHANNEL",
      });
    }
    const result = await this.sendFallbackChannel(
      record.channel,
      resolution,
      record.content,
      record.id,
    );
    return this.settleFallback(record, result);
  }

  prepareRequiredDeliveries(
    input: Omit<PrepareRequiredDeliveriesInput, "incidentId" | "phase"> & {
      readonly deduplicationKeyPrefix: string;
    },
  ): Promise<readonly [RequiredDeliveryIdentity, RequiredDeliveryIdentity]> {
    const prefix = parseIncidentDeduplicationKeyPrefix(
      input.deduplicationKeyPrefix,
    );
    return this.requiredStore.prepareRequiredDeliveries({
      incidentId: prefix.incidentId,
      phase: prefix.phase,
      recipientMemberId: input.recipientMemberId,
      ruleId: input.ruleId,
      content: input.content,
    });
  }

  async dispatch(
    claim: RequiredDeliveryClaim,
    signal: AbortSignal,
  ): Promise<RequiredDeliveryDispatchResult> {
    if (claim.channel === "feishu") {
      const binding = await this.imBindingRepo.findOne({
        where: {
          memberId: claim.recipientMemberId,
          imChannel: "feishu",
        },
      });
      if (!binding) {
        return { status: "failed", failureReason: "missing_recipient_target" };
      }
      let client: FeishuMessageClient;
      try {
        client = this.providerChannels.feishu();
      } catch {
        return { status: "failed", failureReason: "provider_request_failed" };
      }
      try {
        const accepted = await client.sendText({
          openId: binding.imUserId,
          text: claim.content,
          uuid: claim.providerIdempotencyKey,
          signal,
        });
        return { status: "sent", providerMessageId: accepted.messageId };
      } catch (error) {
        return this.classifyFeishuFailure(error);
      }
    }

    const member = await this.memberRepo.findOneBy({
      id: claim.recipientMemberId,
    });
    if (!member?.email) {
      return { status: "failed", failureReason: "missing_recipient_target" };
    }
    let channel: NotificationChannel;
    try {
      channel = this.providerChannels.email();
    } catch {
      return { status: "failed", failureReason: "provider_request_failed" };
    }
    const result = await channel.send({
      to: member.email,
      subject: "TaskSync incident",
      body: claim.content,
      idempotencyKey: claim.providerIdempotencyKey,
      signal,
    });
    if (result.success) {
      return {
        status: "sent",
        providerMessageId: result.messageId ?? null,
      };
    }
    return result.failureDisposition === "unknown"
      ? { status: "outcome_unknown" }
      : { status: "failed", failureReason: "provider_request_failed" };
  }

  private classifyFeishuFailure(error: unknown): RequiredDeliveryDispatchResult {
    if (
      error instanceof FeishuMessageError &&
      (error.kind === "timeout" || error.kind === "network_error")
    ) {
      return { status: "outcome_unknown" };
    }
    return { status: "failed", failureReason: "provider_request_failed" };
  }

  private async persistThenSendFallback(
    input: NotificationFallbackDeliveryInput,
    channel: NotificationChannelName,
    resolution: ChannelResolution,
    fallbackFromRecordId: string | null = null,
  ): Promise<NotificationRecord> {
    const pending = await this.recordRepo.save(
      this.recordRepo.create({
        ruleId: input.ruleId,
        recipientMemberId: input.recipientMemberId,
        channel,
        content: input.content,
        deliveryMode: "fallback",
        status: "pending",
        fallbackFromRecordId,
      }),
    );
    const result = await this.sendFallbackChannel(
      channel,
      resolution,
      input.content,
      pending.id,
    );
    return this.settleFallback(pending, result);
  }

  private async fallbackSmsToEmail(
    input: NotificationFallbackDeliveryInput,
    originalSmsRecord: NotificationRecord,
  ): Promise<NotificationRecord> {
    const resolution = await this.resolveFallbackTarget(
      "email",
      input.recipientMemberId,
    );
    const fallback = await this.persistThenSendFallback(
      input,
      "email",
      resolution.available ? resolution : { available: false },
      originalSmsRecord.id,
    );
    originalSmsRecord.status = transitionNotificationRecordStatus(
      originalSmsRecord.status,
      "escalated_to_email",
    );
    await this.recordRepo.save(originalSmsRecord);
    return fallback;
  }

  private async settleFallback(
    record: NotificationRecord,
    result: ChannelSendResult,
  ): Promise<NotificationRecord> {
    record.status = transitionNotificationRecordStatus(
      record.status,
      result.success ? "sent" : "failed",
    );
    record.failureReason = result.success
      ? null
      : safeFailureCode(result.errorCode);
    record.providerMessageId = result.success
      ? safeProviderMessageId(result.messageId)
      : null;
    return this.recordRepo.save(record);
  }

  private async resolveFallbackTarget(
    channel: NotificationChannelName,
    recipientMemberId: string,
  ): Promise<ChannelResolution> {
    switch (channel) {
      case "feishu":
      case "dingtalk":
      case "wecom": {
        if (!this.imChannels[channel]) return { available: false };
        const binding = await this.imBindingRepo.findOne({
          where: { memberId: recipientMemberId, imChannel: channel },
        });
        return binding
          ? { available: true, target: binding.imUserId }
          : { available: false };
      }
      case "in_app":
        return { available: true };
      case "sms": {
        if (!this.isSmsEnabled() || !this.smsAdapter) {
          return { available: false };
        }
        const member = await this.memberRepo.findOneBy({ id: recipientMemberId });
        return member?.phone
          ? { available: true, target: member.phone }
          : { available: false };
      }
      case "email": {
        const member = await this.memberRepo.findOneBy({ id: recipientMemberId });
        if (!member?.email) return { available: false };
        try {
          return {
            available: true,
            target: member.email,
            email: this.providerChannels.email(),
          };
        } catch {
          return { available: false };
        }
      }
    }
  }

  private async sendFallbackChannel(
    channel: NotificationChannelName,
    resolution: ChannelResolution,
    content: string,
    recordId: string,
  ): Promise<ChannelSendResult> {
    if (!resolution.available) {
      return { success: false, errorCode: "NO_AVAILABLE_CHANNEL" };
    }
    try {
      switch (channel) {
        case "feishu":
        case "dingtalk":
        case "wecom": {
          const adapter: ImChannelAdapter | undefined = this.imChannels[channel];
          if (!adapter || !resolution.target) {
            return { success: false, errorCode: "NO_ADAPTER" };
          }
          const result = await this.withTimeout(
            adapter.sendMessage(
              { imUserId: resolution.target },
              { text: content },
            ),
          );
          return {
            success: result.success,
            errorCode: result.errorCode,
            messageId: result.messageId,
          };
        }
        case "in_app":
          return { success: true };
        case "sms": {
          if (!this.smsAdapter || !resolution.target) {
            return { success: false, errorCode: "NO_ADAPTER" };
          }
          const result = await this.withTimeout(
            this.smsAdapter.send(resolution.target, content),
          );
          return {
            success: result.success,
            errorCode: result.errorCode,
          };
        }
        case "email": {
          if (!resolution.email || !resolution.target) {
            return { success: false, errorCode: "NO_ADAPTER" };
          }
          const result = await this.withTimeout(
            resolution.email.send({
              to: resolution.target,
              subject: "MediaHub notification",
              body: content,
              idempotencyKey: providerIdempotencyKey(recordId),
            }),
          );
          return {
            success: result.success,
            errorCode: result.errorCode,
            messageId: result.messageId,
          };
        }
      }
    } catch {
      return { success: false, errorCode: "SEND_FAILED" };
    }
  }

  private withTimeout<T>(operation: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("CHANNEL_SEND_TIMEOUT")),
        this.sendTimeoutMs,
      );
    });
    return Promise.race([operation, timeout]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }
}
