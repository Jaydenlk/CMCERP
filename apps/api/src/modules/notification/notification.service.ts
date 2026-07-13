// `NotificationService.notify()` — 全系统唯一对外通知入口（《架构》§3.6/R10：
// "`notification/` 是全系统唯一允许发出'主动播报/提醒类'对外通知的模块，
// 其余业务模块只允许调用 `NotificationService.notify(event)`，不得直接调用
// 具体渠道 SDK"）。本文件是该判据的落地实现，串联规则引擎/免打扰/聚合/渠道
// 派发四个子系统，本身不重复实现任何一个子系统的逻辑（单一职责原则）。
import { HttpStatus, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { NotificationRecord } from "./entities/notification-record.entity";
import {
  NotificationRule,
  NotificationTriggerEvent,
} from "./entities/notification-rule.entity";
import {
  RulesEngineService,
  NotificationEventContext,
} from "./rules-engine/rules-engine.service";
import { QuietHoursService } from "./quiet-hours/quiet-hours.service";
import { DailyDigestBufferService } from "./quiet-hours/daily-digest-buffer.service";
import { appHttpError, validationFailed } from "../auth/http-error.util";
import { ListNotificationRecordsQueryDto } from "./dto/list-notification-records-query.dto";
import { UpdateNotificationRuleDto } from "./dto/update-notification-rule.dto";
import {
  requireNotificationDeliveryRequest,
  type NotificationDeliveryRequest,
} from "./notification-delivery.contracts";
import { NotificationDeliveryService } from "./notification-delivery.service";
import { NotificationRequiredDeliveryExecutor } from "./notification-required-delivery.executor";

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
  delivery?: NotificationDeliveryRequest;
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

@Injectable()
export class NotificationService {
  constructor(
    @InjectRepository(NotificationRecord)
    private readonly recordRepo: Repository<NotificationRecord>,
    private readonly rulesEngine: RulesEngineService,
    private readonly quietHours: QuietHoursService,
    private readonly digestBuffer: DailyDigestBufferService,
    private readonly deliveryService: NotificationDeliveryService,
    private readonly requiredDeliveryExecutor: NotificationRequiredDeliveryExecutor,
  ) {}

  /**
   * 唯一对外入口。返回值按收件人逐条给出处理结果，供调用方/测试断言。
   * @throws 若 `triggerEvent` 对应的 `NotificationRule` 尚未配置。
   */
  async notify(input: NotifyInput): Promise<NotifyOutcome[]> {
    const delivery = requireNotificationDeliveryRequest(input.delivery);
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
        await this.notifyOneRecipient(rule, recipientMemberId, input, delivery),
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
    const pendingRecords = await this.recordRepo.find({
      where: { deliveryMode: "fallback", status: "pending" },
    });
    const flushed: NotificationRecord[] = [];
    for (const record of pendingRecords) {
      flushed.push(await this.deliveryService.deliverExistingFallback(record));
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
    delivery: NotificationDeliveryRequest,
  ): Promise<NotifyOutcome> {
    if (delivery.mode === "all_required") {
      const identities = await this.deliveryService.prepareRequiredDeliveries({
        ruleId: rule.id,
        recipientMemberId,
        content: input.content,
        deduplicationKeyPrefix: delivery.deduplicationKeyPrefix,
      });
      await Promise.allSettled(
        identities.map((identity) =>
          this.requiredDeliveryExecutor.execute(identity),
        ),
      );
      const durableRecords = await this.recordRepo.findBy({
        id: In(identities.map(({ id }) => id)),
      });
      const recordsById = new Map(
        durableRecords.map((record) => [record.id, record]),
      );
      const records = identities.map(({ id }) => {
        const record = recordsById.get(id);
        if (!record) {
          throw new Error(`Required delivery record disappeared: ${id}`);
        }
        return record;
      });
      return {
        recipientMemberId,
        suppressedByQuietHours: false,
        queuedForDigest: false,
        records,
      };
    }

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
      const channel = rule.channelsInOrder[0];
      if (!channel) {
        throw new Error(`Notification rule has no channels: ${rule.id}`);
      }
      const record = await this.deliveryService.createQuietHoursPending({
        ruleId: rule.id,
        recipientMemberId,
        channel,
        content: input.content,
      });
      return {
        recipientMemberId,
        suppressedByQuietHours: true,
        queuedForDigest: false,
        records: [record],
      };
    }

    const records = await this.deliveryService.deliverFallback({
      ruleId: rule.id,
      recipientMemberId,
      channelsInOrder: rule.channelsInOrder,
      content: input.content,
    });
    return {
      recipientMemberId,
      suppressedByQuietHours: false,
      queuedForDigest: false,
      records,
    };
  }

}
