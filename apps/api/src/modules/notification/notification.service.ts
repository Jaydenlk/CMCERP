// `NotificationService.notify()` — 全系统唯一对外通知入口（《架构》§3.6/R10：
// "`notification/` 是全系统唯一允许发出'主动播报/提醒类'对外通知的模块，
// 其余业务模块只允许调用 `NotificationService.notify(event)`，不得直接调用
// 具体渠道 SDK"）。本文件是该判据的落地实现，串联规则引擎/免打扰/聚合/渠道
// 派发四个子系统，本身不重复实现任何一个子系统的逻辑（单一职责原则）。
import { randomUUID } from "node:crypto";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { Member } from "../org/entities/member.entity";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { NotificationRecord } from "./entities/notification-record.entity";
import {
  NotificationChannelName,
  NotificationRule,
  NotificationTriggerEvent,
} from "./entities/notification-rule.entity";
import {
  RulesEngineService,
  NotificationEventContext,
} from "./rules-engine/rules-engine.service";
import { QuietHoursService } from "./quiet-hours/quiet-hours.service";
import { DailyDigestBufferService } from "./quiet-hours/daily-digest-buffer.service";
import { IM_CHANNEL_REGISTRY } from "./channels/im-channel.registry";
import type { ImChannelRegistry } from "./channels/im-channel.registry";
import { resolveSmsProvider, SMS_ADAPTER } from "./channels/sms-adapter.interface";
import type { SmsAdapter } from "./channels/sms-adapter.interface";
import { EMAIL_NOTIFICATION_CHANNEL } from "./channels/notification-channel.interface";
import type { NotificationChannel } from "./channels/notification-channel.interface";
import { HttpStatus } from "@nestjs/common";
import { appHttpError, validationFailed } from "../auth/http-error.util";
import { ListNotificationRecordsQueryDto } from "./dto/list-notification-records-query.dto";
import { UpdateNotificationRuleDto } from "./dto/update-notification-rule.dto";
import { providerIdempotencyKey } from "./notification-delivery.contracts";

/** 单渠道派发的超时时长（默认 10s），《数据模型》§11.2.1"发送失败或超时(默认10s)"。 */
const CHANNEL_SEND_TIMEOUT_MS = 10_000;

const MAX_PAGE_SIZE = 100;

export interface PagedResult<T> {
  data: T[];
  meta: { page: number; pageSize: number; total: number };
}

export interface NotifyInput {
  triggerEvent: NotificationTriggerEvent;
  /** 已由调用方按场景拼好的通知正文；本服务不做模板渲染（单一职责）。 */
  content: string;
  context?: NotificationEventContext;
  /** 显式指定收件人，跳过 `recipientRoleScope` 角色解析（升级通知等场景使用）。 */
  recipientMemberIdsOverride?: string[];
  /** 无视 `quietHoursRespected` 强制立即发送（升级通知场景使用），默认 `false`。 */
  forceImmediate?: boolean;
  /**
   * 供测试/调用方注入固定的判定时刻，默认当前时间——与 `escalation.service.ts`
   * `checkAndEscalate()`/本文件 `flushQuietHoursPending()` 的既有 `now` 注入
   * 约定保持一致（T34 返修：`isWithinQuietHours()` 本身早已支持传参，但
   * `notifyOneRecipient()` 此前在方法内部硬取 `new Date()`，未把注入通道打通
   * 到 `notify()` 入口，导致依赖真实墙钟的核心派发测试随运行时刻漂移）。
   */
  now?: Date;
}

export interface NotifyOutcome {
  recipientMemberId: string;
  suppressedByQuietHours: boolean;
  queuedForDigest: boolean;
  records: NotificationRecord[];
}

interface ChannelResolution {
  available: boolean;
  /** IM 渠道：投递目标；sms：收件人手机号；email：收件人邮箱；in_app：无需目标。 */
  target?: string;
}

@Injectable()
export class NotificationService {
  constructor(
    @InjectRepository(NotificationRecord)
    private readonly recordRepo: Repository<NotificationRecord>,
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(ImAccountBinding)
    private readonly imBindingRepo: Repository<ImAccountBinding>,
    private readonly rulesEngine: RulesEngineService,
    private readonly quietHours: QuietHoursService,
    private readonly digestBuffer: DailyDigestBufferService,
    @Inject(IM_CHANNEL_REGISTRY)
    private readonly imChannels: ImChannelRegistry,
    @Optional()
    @Inject(SMS_ADAPTER)
    private readonly smsAdapter: SmsAdapter | undefined,
    @Optional()
    @Inject(EMAIL_NOTIFICATION_CHANNEL)
    private readonly emailChannel: NotificationChannel | undefined,
  ) {}

  /**
   * 唯一对外入口。返回值按收件人逐条给出处理结果，供调用方/测试断言。
   * @throws 若 `triggerEvent` 对应的 `NotificationRule` 尚未配置。
   */
  async notify(input: NotifyInput): Promise<NotifyOutcome[]> {
    const rule = await this.rulesEngine.getRule(input.triggerEvent);
    if (!rule) {
      throw validationFailed(
        `触发事件 ${input.triggerEvent} 尚未配置 NotificationRule，无法路由通知`,
      );
    }

    const recipientMemberIds =
      input.recipientMemberIdsOverride ??
      (await this.rulesEngine.resolveRecipients(
        rule.recipientRoleScope,
        input.context,
      ));

    const outcomes: NotifyOutcome[] = [];
    for (const recipientMemberId of recipientMemberIds) {
      outcomes.push(
        await this.notifyOneRecipient(rule, recipientMemberId, input),
      );
    }
    return outcomes;
  }

  // -------------------------------------------------------------------
  // 《接口》§3.10 四端点的业务逻辑落点（controller 只做路由+权限声明）
  // -------------------------------------------------------------------

  /** `GET /notification/rules`（`+SA`）。 */
  async listRules(): Promise<NotificationRule[]> {
    return this.rulesEngine.listRules();
  }

  /** `PATCH /notification/rules/:triggerEvent`（`+SA`）——"规则调整立即生效"。 */
  async updateRule(
    triggerEvent: NotificationTriggerEvent,
    dto: UpdateNotificationRuleDto,
  ): Promise<NotificationRule> {
    return this.rulesEngine.updateRule(triggerEvent, dto);
  }

  /**
   * `GET /notification/records`（`SELF`——仅自己收到的）。异常测试要点"干事查
   * 他人通知记录 → 403"：若显式传入的 `recipientMemberId` 不等于当前登录人
   * 自己，直接拒绝（而非静默改写为自己的 id），见 DTO 文件头注释。
   */
  async listRecords(
    selfMemberId: string,
    query: ListNotificationRecordsQueryDto,
  ): Promise<PagedResult<NotificationRecord>> {
    if (query.recipientMemberId && query.recipientMemberId !== selfMemberId) {
      throw appHttpError(
        HttpStatus.FORBIDDEN,
        "FORBIDDEN_ROLE",
        "只能查看自己收到的通知",
      );
    }

    const page = query.page && query.page > 0 ? query.page : 1;
    const pageSize =
      query.pageSize && query.pageSize > 0
        ? Math.min(query.pageSize, MAX_PAGE_SIZE)
        : 20;

    const qb = this.recordRepo
      .createQueryBuilder("record")
      .where("record.recipientMemberId = :selfMemberId", { selfMemberId });
    if (query.channel) {
      qb.andWhere("record.channel = :channel", { channel: query.channel });
    }
    if (query.status) {
      qb.andWhere("record.status = :status", { status: query.status });
    }
    if (query.from) {
      qb.andWhere("record.createdAt >= :from", { from: new Date(query.from) });
    }
    if (query.to) {
      qb.andWhere("record.createdAt <= :to", { to: new Date(query.to) });
    }
    qb.orderBy("record.createdAt", "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [data, total] = await qb.getManyAndCount();
    return { data, meta: { page, pageSize, total } };
  }

  /**
   * 免打扰时段结束后，重新尝试派发全部滞留在 `status='pending'` 的记录
   * （供定时任务调用；`notification/` 尚未接入 `app.module.ts`——同
   * `task/`/`org/` 等既有模块一致的"暂不接入运行期装配"现状，接线本身
   * 留待后续集成任务，见 T34 worktree 纪律"app.module.ts 零改动"）。
   */
  async flushQuietHoursPending(now: Date = new Date()): Promise<NotificationRecord[]> {
    if (this.quietHours.isWithinQuietHours(now)) return [];
    const pendingRecords = await this.recordRepo.find({ where: { status: "pending" } });
    const flushed: NotificationRecord[] = [];
    for (const record of pendingRecords) {
      flushed.push(await this.dispatchExistingRecord(record));
    }
    return flushed;
  }

  // -------------------------------------------------------------------
  // 内部实现
  // -------------------------------------------------------------------

  private async notifyOneRecipient(
    rule: NotificationRule,
    recipientMemberId: string,
    input: NotifyInput,
  ): Promise<NotifyOutcome> {
    // 每日聚合简报：`triggerEvent==='daily_digest'` 本身是"发摘要"这个动作，
    // 恒走实时发送，不再二次入队（否则摘要永远发不出去）。
    if (rule.aggregationMode === "daily_digest" && rule.triggerEvent !== "daily_digest") {
      this.digestBuffer.push(recipientMemberId, input.content);
      return {
        recipientMemberId,
        suppressedByQuietHours: false,
        queuedForDigest: true,
        records: [],
      };
    }

    const now = input.now ?? new Date();
    if (
      rule.quietHoursRespected &&
      !input.forceImmediate &&
      this.quietHours.isWithinQuietHours(now)
    ) {
      const record = await this.recordRepo.save(
        this.recordRepo.create({
          ruleId: rule.id,
          recipientMemberId,
          channel: rule.channelsInOrder[0],
          content: input.content,
          status: "pending",
        }),
      );
      return {
        recipientMemberId,
        suppressedByQuietHours: true,
        queuedForDigest: false,
        records: [record],
      };
    }

    const records = await this.dispatchToRecipient(rule, recipientMemberId, input.content);
    return {
      recipientMemberId,
      suppressedByQuietHours: false,
      queuedForDigest: false,
      records,
    };
  }

  private async dispatchToRecipient(
    rule: NotificationRule,
    recipientMemberId: string,
    content: string,
  ): Promise<NotificationRecord[]> {
    for (const channel of rule.channelsInOrder) {
      const resolution = await this.resolveChannelTarget(channel, recipientMemberId);
      if (!resolution.available) continue;

      const record = await this.sendAndPersist(
        rule.id,
        recipientMemberId,
        channel,
        content,
        resolution,
      );

      if (channel === "sms" && record.status === "failed") {
        const fallback = await this.fallbackSmsToEmail(
          rule.id,
          recipientMemberId,
          content,
          record,
        );
        return [record, fallback];
      }
      return [record];
    }

    // `channelsInOrder` 中没有一个渠道当前可用（如收件人未绑定对应 IM 账号、
    // `SMS_PROVIDER=none`、email/dingtalk/wecom 渠道尚未接入真实实现）——
    // 诚实记录"未送达"，不静默丢弃，也不报错中断调用方业务流程。
    const record = await this.recordRepo.save(
      this.recordRepo.create({
        ruleId: rule.id,
        recipientMemberId,
        channel: rule.channelsInOrder[0],
        content,
        status: "failed",
        failureReason:
          "channelsInOrder 中没有一个渠道当前可用（收件人未绑定对应账号，或该渠道适配器/供应商尚未接入）",
      }),
    );
    return [record];
  }

  private async dispatchExistingRecord(
    record: NotificationRecord,
  ): Promise<NotificationRecord> {
    const resolution = await this.resolveChannelTarget(
      record.channel,
      record.recipientMemberId,
    );
    if (!resolution.available) {
      record.status = "failed";
      record.failureReason = "免打扰时段结束后重试：渠道仍不可用";
      return this.recordRepo.save(record);
    }
    const sendResult = await this.sendViaChannel(record.channel, resolution, record.content);
    record.status = sendResult.success ? "sent" : "failed";
    record.failureReason = sendResult.success ? null : (sendResult.errorCode ?? "发送失败");
    record.providerMessageId = sendResult.messageId ?? record.providerMessageId;
    return this.recordRepo.save(record);
  }

  /**
   * 判定某收件人在给定渠道上"当前是否可达"：
   * - `feishu`/`dingtalk`/`wecom`：需要该渠道已在 `IM_CHANNEL_REGISTRY` 登记
   *   适配器（`dingtalk`/`wecom` 在 T37 落地前恒为空）且收件人存在对应
   *   `ImAccountBinding`。
   * - `in_app`：恒可达（站内信，无外部依赖）。
   * - `sms`：`SMS_PROVIDER!=='none'` 且已绑定 `SmsAdapter`（T36 落地前恒不可
   *   达，`SMS_PROVIDER=none` 时判据要求"静默跳过不报错"，本方法以
   *   "不可达→跳到下一渠道"实现，不抛错）。
   * - `email`：已绑定 `NotificationChannel`（T35 落地前恒不可达）且收件人
   *   `Member.email` 非空。
   */
  private async resolveChannelTarget(
    channel: NotificationChannelName,
    recipientMemberId: string,
  ): Promise<ChannelResolution> {
    switch (channel) {
      case "feishu":
      case "dingtalk":
      case "wecom": {
        const adapter = this.imChannels[channel];
        if (!adapter) return { available: false };
        const binding = await this.imBindingRepo.findOne({
          where: { memberId: recipientMemberId, imChannel: channel },
        });
        if (!binding) return { available: false };
        return { available: true, target: binding.imUserId };
      }
      case "in_app":
        return { available: true };
      case "sms": {
        if (resolveSmsProvider() === "none" || !this.smsAdapter) {
          return { available: false };
        }
        const member = await this.memberRepo.findOneBy({ id: recipientMemberId });
        if (!member?.phone) return { available: false };
        return { available: true, target: member.phone };
      }
      case "email": {
        if (!this.emailChannel) return { available: false };
        const member = await this.memberRepo.findOneBy({ id: recipientMemberId });
        if (!member?.email) return { available: false };
        return { available: true, target: member.email };
      }
    }
  }

  private async sendViaChannel(
    channel: NotificationChannelName,
    resolution: ChannelResolution,
    content: string,
  ): Promise<{ success: boolean; errorCode?: string; messageId?: string }> {
    try {
      switch (channel) {
        case "feishu":
        case "dingtalk":
        case "wecom": {
          const adapter = this.imChannels[channel];
          if (!adapter || !resolution.target) return { success: false, errorCode: "NO_ADAPTER" };
          const result = await this.withTimeout(
            adapter.sendMessage({ imUserId: resolution.target }, { text: content }),
          );
          return { success: result.success, errorCode: result.errorCode };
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
          return { success: result.success, errorCode: result.errorCode };
        }
        case "email": {
          if (!this.emailChannel || !resolution.target) {
            return { success: false, errorCode: "NO_ADAPTER" };
          }
          const result = await this.withTimeout(
            this.emailChannel.send({
              to: resolution.target,
              subject: "MediaHub 通知",
              body: content,
              idempotencyKey: providerIdempotencyKey(randomUUID()),
            }),
          );
          return { success: result.success, errorCode: result.errorCode, messageId: result.messageId };
        }
      }
    } catch (error) {
      return {
        success: false,
        errorCode: error instanceof Error ? error.message : "UNKNOWN_ERROR",
      };
    }
  }

  private async sendAndPersist(
    ruleId: string,
    recipientMemberId: string,
    channel: NotificationChannelName,
    content: string,
    resolution: ChannelResolution,
  ): Promise<NotificationRecord> {
    const sendResult = await this.sendViaChannel(channel, resolution, content);
    const record = this.recordRepo.create({
      ruleId,
      recipientMemberId,
      channel,
      content,
      status: sendResult.success ? "sent" : "failed",
      failureReason: sendResult.success ? null : (sendResult.errorCode ?? "发送失败"),
      providerMessageId: sendResult.messageId ?? null,
    });
    return this.recordRepo.save(record);
  }

  /**
   * 短信失败自动降级为邮件（PRD §4.9/§4.12，《架构》§3.5 判据）：同一事务内
   * （本仓库既有模块目前均未引入显式 `queryRunner` 事务包裹，见
   * `org.service.ts`/`task.service.ts` 先例，本文件保持一致——真正的数据库
   * 事务包裹属横切关注点，非本任务新增范围）生成一条 `channel='email'`
   * 的新记录，`fallbackFromRecordId` 指向原记录，内容与原记录一致
   * （《数据模型》§11.2.1 判据"入参一致"）；随后把原记录的 `status`
   * 从 `failed` 迁移到 `escalated_to_email`，标记"已处理"。
   *
   * 真实 `SmsAdapter` 尚未接入（留 T36），本方法在 T34 范围内因
   * `resolveChannelTarget('sms', ...)` 恒返回不可用而不会被触发到——保留
   * 该分支是为 T36 接入真实短信适配器后即可复用本方法，无需改动
   * `notification.service.ts`。
   */
  private async fallbackSmsToEmail(
    ruleId: string,
    recipientMemberId: string,
    content: string,
    originalSmsRecord: NotificationRecord,
  ): Promise<NotificationRecord> {
    const resolution = await this.resolveChannelTarget("email", recipientMemberId);
    const sendResult = resolution.available
      ? await this.sendViaChannel("email", resolution, content)
      : { success: false, errorCode: "NO_ADAPTER" };

    const fallbackRecord = await this.recordRepo.save(
      this.recordRepo.create({
        ruleId,
        recipientMemberId,
        channel: "email",
        content,
        status: sendResult.success ? "sent" : "failed",
        failureReason: sendResult.success ? null : (sendResult.errorCode ?? "发送失败"),
        fallbackFromRecordId: originalSmsRecord.id,
        providerMessageId: sendResult.messageId ?? null,
      }),
    );

    originalSmsRecord.status = "escalated_to_email";
    await this.recordRepo.save(originalSmsRecord);

    return fallbackRecord;
  }

  /**
   * `Promise.race` 一旦有一方落定，`setTimeout` 句柄若不显式 `clearTimeout`，
   * 会在真实定时器场景下继续占用事件循环直到 10s 后触发（Jest 场景表现为
   * "Jest did not exit one second after the test run"），本方法在 `finally`
   * 中清理，避免遗留悬挂句柄。
   */
  private withTimeout<T>(promise: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error("CHANNEL_SEND_TIMEOUT")), CHANNEL_SEND_TIMEOUT_MS);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }
}
