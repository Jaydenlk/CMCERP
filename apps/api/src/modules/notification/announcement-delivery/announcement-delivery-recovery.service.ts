// 公告投递 recovery/dispatch 常驻服务 — docs/17d §9 步骤 5、D11 终值参数
// （30-60 秒 tick、固定退避、批量 20-50、飞书并发 2-4，空扫描不打日志）。
//
// 结构对齐参照实现 `NotificationRequiredDeliveryRecoveryService`
// （`OnApplicationBootstrap` 立即跑一次 + `setInterval`，
// `OnApplicationShutdown` 置 stopping + 清 interval + 等待在飞 run 完成），
// 独立 DI token、独立 env 前缀 `ANN2_*`，不共享
// `NOTIFICATION_DELIVERY_RUNTIME_CONFIG`（第 7 节固定接口契约逐字）。
//
// 每次 tick 顺序（§9 步骤 5）：
// 1. `ensureAttemptsForNewRecipients()`：捞尚未建 Attempt 行的 PENDING
//    Recipient，补建 FEISHU+IN_APP 两条 Attempt——这是"不在 createPublication
//    事务内同步触发，改为 recovery 服务常驻轮询自然捞到新 PENDING 行"
//    （D11 终值）的具体落点。
// 2. `recoverExpiredLeases()`（两渠道）：崩溃恢复。
// 3. `claimWaitingBindingDue()`：WAITING_BINDING 重查（D14-C）。
// 4. `listDue()` + dispatcher：正常投递，FEISHU 并发 2-4（D11 终值）。
import {
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { AnnouncementDeliveryStore } from "./announcement-delivery.store";
import { AnnouncementFeishuDispatcher } from "./announcement-feishu.dispatcher";
import { AnnouncementInAppDispatcher } from "./announcement-in-app.dispatcher";

const MAX_EXECUTION_BATCHES_PER_TICK = 10;
const MAX_DELIVERIES_PER_TICK = 1_000;
/** D11 终值：飞书调用并发 2-4，取中间值 3；IN_APP 落库无外部 IO，允许更高并发（不占用飞书配额）。 */
const FEISHU_DISPATCH_CONCURRENCY = 3;
const IN_APP_DISPATCH_CONCURRENCY = 10;

/**
 * G65：生产优雅关闭超时。`onApplicationShutdown()` 等待在飞 tick
 * (`this.active`) 完成时的硬上限——裸 `await this.active` 在 DB/外部依赖
 * 卡住时会让 `app.close()`/redeploy 永久挂起（无法返回，需强杀部署进程）。
 * 取值理由与结构对齐参照实现 `NotificationRequiredDeliveryRecoveryService`
 * 的同名常量逐字一致（见该文件注释）：5s 足够覆盖稳态下单次 tick 的正常
 * 耗时，且本服务同样依赖租约（`recoverExpiredLeases`）做崩溃恢复——提前
 * 放行不会丢单，只是让卡住的尾巴延后到下次 recovery 处理。
 */
export const SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS = 5_000;

export interface AnnouncementDeliveryRecoveryConfig {
  /** D11 终值：30-60 秒 tick（非秒级忙轮询）。 */
  readonly recoveryIntervalSeconds: number;
  /** D11 终值：批量 20-50。 */
  readonly recoveryBatchSize: number;
  /** D15 终值：expiresAt 固化用小时数（默认 72，见 external-integrations.ts）。 */
  readonly deliveryExpiryHours: number;
}

function boundedInteger(value: number, minimum: number, maximum: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`Announcement delivery recovery ${field} is invalid`);
  }
  return value;
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (item === undefined) continue;
      await worker(item);
    }
  });
  await Promise.all(workers);
}

export class AnnouncementDeliveryRecoveryService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AnnouncementDeliveryRecoveryService.name);
  private readonly recoveryIntervalMs: number;
  private readonly recoveryBatchSize: number;
  private readonly deliveryExpiryHours: number;
  private interval: NodeJS.Timeout | undefined;
  private active: Promise<void> | undefined;
  private stopping = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly store: AnnouncementDeliveryStore,
    private readonly feishuDispatcher: AnnouncementFeishuDispatcher,
    private readonly inAppDispatcher: AnnouncementInAppDispatcher,
    config: AnnouncementDeliveryRecoveryConfig,
  ) {
    this.recoveryIntervalMs =
      boundedInteger(config.recoveryIntervalSeconds, 30, 60, "recoveryIntervalSeconds") * 1_000;
    this.recoveryBatchSize = boundedInteger(config.recoveryBatchSize, 20, 50, "recoveryBatchSize");
    this.deliveryExpiryHours = boundedInteger(config.deliveryExpiryHours, 1, 720, "deliveryExpiryHours");
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.runOnce();
    this.interval = setInterval(() => {
      void this.runOnce().catch(() => {
        this.logger.error("Announcement delivery recovery tick failed");
      });
    }, this.recoveryIntervalMs);
  }

  runOnce(): Promise<void> {
    if (this.stopping) return Promise.resolve();
    if (this.active) return this.active;
    const tracked = this.tick().finally(() => {
      if (this.active === tracked) this.active = undefined;
    });
    this.active = tracked;
    return tracked;
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.interval !== undefined) clearInterval(this.interval);
    const active = this.active;
    if (active === undefined) return;

    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve();
      }, SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS);
    });
    try {
      await Promise.race([active, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (timedOut) {
      this.logger.warn(
        `Announcement delivery recovery tick did not finish within ${SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS}ms shutdown window; proceeding with shutdown`,
      );
    }
  }

  private async tick(): Promise<void> {
    const created = await this.ensureAttemptsForNewRecipients();

    const recoveredFeishu = await this.store.recoverExpiredLeases("FEISHU", this.recoveryBatchSize);
    const recoveredInApp = await this.store.recoverExpiredLeases("IN_APP", this.recoveryBatchSize);
    const waitingBindingResults = await this.store.claimWaitingBindingDue(this.recoveryBatchSize);

    const hardCap = Math.min(this.recoveryBatchSize * MAX_EXECUTION_BATCHES_PER_TICK, MAX_DELIVERIES_PER_TICK);
    const dueFeishu = await this.store.listDue("FEISHU", hardCap);
    const dueInApp = await this.store.listDue("IN_APP", hardCap);

    await runWithConcurrency(dueFeishu, FEISHU_DISPATCH_CONCURRENCY, async (item) => {
      await this.feishuDispatcher.dispatch(item.id, randomUUID());
    });
    await runWithConcurrency(dueInApp, IN_APP_DISPATCH_CONCURRENCY, async (item) => {
      await this.inAppDispatcher.dispatch(item.id, randomUUID());
    });

    // D11 终值：空扫描不打日志。
    const totalWork =
      created +
      recoveredFeishu.length +
      recoveredInApp.length +
      waitingBindingResults.length +
      dueFeishu.length +
      dueInApp.length;
    if (totalWork > 0) {
      this.logger.log(
        `Announcement delivery recovery created=${created} recoveredFeishu=${recoveredFeishu.length} ` +
          `recoveredInApp=${recoveredInApp.length} waitingBinding=${waitingBindingResults.length} ` +
          `dispatchedFeishu=${dueFeishu.length} dispatchedInApp=${dueInApp.length}`,
      );
    }
  }

  /**
   * D11 终值："不在 createPublication() 事务内同步触发，改为该 recovery
   * 服务的常驻轮询自然捞到新 PENDING 行"——本方法是该语义的具体落点：
   * 捞出尚未有任何 Attempt 行的 `AnnouncementRecipient(status='PENDING')`，
   * 为其补建 FEISHU+IN_APP 两条 Attempt。`ensureAttempts()`
   * 内部按 `(announcementRecipientId, channel)` 做
   * `ON CONFLICT DO NOTHING`，多次轮询同一批新行不会重复建单。
   */
  private async ensureAttemptsForNewRecipients(): Promise<number> {
    const rows: unknown = await this.dataSource.query(
      `SELECT "recipient"."id" AS "id", "recipient"."publicationId" AS "publicationId",
              "recipient"."memberId" AS "memberId", "publication"."publishedAt" AS "publishedAt"
       FROM "announcement_recipients" AS "recipient"
       INNER JOIN "announcement_publications" AS "publication" ON "publication"."id" = "recipient"."publicationId"
       WHERE NOT EXISTS (
         SELECT 1 FROM "announcement_delivery_attempts" AS "a"
         WHERE "a"."announcementRecipientId" = "recipient"."id"
       )
       ORDER BY "recipient"."createdAt", "recipient"."id"
       LIMIT $1::integer`,
      [this.recoveryBatchSize],
    );
    const list = Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
    for (const row of list) {
      await this.store.ensureAttempts({
        announcementRecipientId: String(row.id),
        publicationId: String(row.publicationId),
        memberId: String(row.memberId),
        publishedAt: row.publishedAt instanceof Date ? row.publishedAt : new Date(String(row.publishedAt)),
        expiryHours: this.deliveryExpiryHours,
      });
    }
    return list.length;
  }
}
