import {
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { NotificationRequiredDeliveryExecutor } from "./notification-required-delivery.executor";
import { NotificationRequiredDeliveryStore } from "./notification-required-delivery.store";

const MAX_EXECUTION_BATCHES_PER_TICK = 10;
const MAX_DELIVERIES_PER_TICK = 1_000;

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
    await this.active;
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
