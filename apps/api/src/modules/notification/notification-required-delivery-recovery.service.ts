import {
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { NotificationRequiredDeliveryExecutor } from "./notification-required-delivery.executor";
import { NotificationRequiredDeliveryStore } from "./notification-required-delivery.store";

const MAX_EXECUTION_BATCHES_PER_TICK = 10;
const MAX_DELIVERIES_PER_TICK = 1_000;

/**
 * G65：生产优雅关闭超时。`onApplicationShutdown()` 等待在飞 tick
 * (`this.active`) 完成时的硬上限——裸 `await this.active` 在 DB/外部依赖
 * 卡住时会让 `app.close()`/redeploy 永久挂起（无法返回，需强杀部署进程）。
 *
 * 5s 的取值理由：
 * - 稳态下单次 tick（`recoverExpiredLeases` + `listDue` 最多
 *   `recoveryBatchSize * 10` 条、执行走 `Promise.allSettled` 分页）通常在
 *   远小于 1s 内完成，5s 留出充分余量让"正常但略慢"的 tick 跑完；
 * - 万一 DB/外部依赖真的挂住，5s 后放行 shutdown 继续返回，不让部署进程
 *   无限期卡死；
 * - 提前放行不会丢单：本服务的 claim 逻辑（`recoverExpiredLeases`）本就
 *   假定进程可能被直接 `SIGKILL`（无优雅关闭窗口），下一次进程/tick 会在
 *   租约到期后重新捞回未完成的条目——超时放行只是让"卡住的尾巴"延后到
 *   下次 recovery 处理，语义上与硬杀进程时的既有容错路径一致。
 */
export const SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS = 5_000;

export interface NotificationRequiredDeliveryRecoveryConfig {
  readonly recoveryIntervalSeconds: number;
  readonly recoveryBatchSize: number;
}

function boundedInteger(
  value: number,
  minimum: number,
  maximum: number,
  field: string,
): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`Required delivery ${field} is invalid`);
  }
  return value;
}

export class NotificationRequiredDeliveryRecoveryService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(
    NotificationRequiredDeliveryRecoveryService.name,
  );
  private readonly recoveryIntervalMs: number;
  private readonly recoveryBatchSize: number;
  private interval: NodeJS.Timeout | undefined;
  private active: Promise<void> | undefined;
  private stopping = false;

  constructor(
    private readonly store: NotificationRequiredDeliveryStore,
    private readonly executor: NotificationRequiredDeliveryExecutor,
    config: NotificationRequiredDeliveryRecoveryConfig,
  ) {
    this.recoveryIntervalMs = boundedInteger(
      config.recoveryIntervalSeconds,
      5,
      60,
      "recoveryIntervalSeconds",
    ) * 1_000;
    this.recoveryBatchSize = boundedInteger(
      config.recoveryBatchSize,
      1,
      1_000,
      "recoveryBatchSize",
    );
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.runOnce();
    this.interval = setInterval(() => {
      void this.runOnce().catch(() => {
        this.logger.error("Required delivery recovery tick failed");
      });
    }, this.recoveryIntervalMs);
  }

  runOnce(): Promise<void> {
    if (this.stopping) return Promise.resolve();
    if (this.active) return this.active;
    const tracked = this.recoverAndExecute().finally(() => {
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
        `Required delivery recovery tick did not finish within ${SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS}ms shutdown window; proceeding with shutdown`,
      );
    }
  }

  private async recoverAndExecute(): Promise<void> {
    const hardCap = Math.min(
      this.recoveryBatchSize * MAX_EXECUTION_BATCHES_PER_TICK,
      MAX_DELIVERIES_PER_TICK,
    );
    const recovered = await this.store.recoverExpiredLeases(
      this.recoveryBatchSize,
    );

    const due = await this.store.listDue(hardCap);
    for (let offset = 0; offset < due.length; offset += this.recoveryBatchSize) {
      const page = due.slice(offset, offset + this.recoveryBatchSize);
      await Promise.allSettled(page.map((identity) => this.executor.execute(identity)));
    }
    if (recovered.length > 0 || due.length > 0) {
      this.logger.log(
        `Required delivery recovery recovered=${recovered.length} executed=${due.length}`,
      );
    }
  }
}
