import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import type { TaskSyncWorkerConfig } from "../../config/external-integrations";
import {
  TASK_SYNC_WORKER_CONFIG,
  TaskSyncOutboxQueue,
} from "./task-sync-outbox.queue";
import { TaskSyncOutboxStore } from "./task-sync-outbox.store";

@Injectable()
export class TaskSyncOutboxRecoveryService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(TaskSyncOutboxRecoveryService.name);
  private interval: NodeJS.Timeout | undefined;
  private active: Promise<void> | undefined;
  private stopping = false;

  constructor(
    private readonly store: TaskSyncOutboxStore,
    private readonly wakeups: TaskSyncOutboxQueue,
    @Inject(TASK_SYNC_WORKER_CONFIG)
    private readonly config: TaskSyncWorkerConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.runOnce();
    this.interval = setInterval(() => {
      void this.runOnce().catch(() => {
        this.logger.error("TaskSync Outbox recovery tick failed");
      });
    }, this.config.recoveryIntervalSeconds * 1_000);
  }

  runOnce(): Promise<void> {
    if (this.stopping) return Promise.resolve();
    if (this.active) return this.active;
    const tracked = this.recoverAndEnqueue().finally(() => {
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

  private async recoverAndEnqueue(): Promise<void> {
    const recovered = await this.store.recoverExpiredLeases(
      this.config.recoveryBatchSize,
    );
    const wakeups = await this.store.listWakeups(this.config.recoveryBatchSize);
    for (const wakeup of wakeups) await this.wakeups.enqueue(wakeup);
    if (recovered.length > 0 || wakeups.length > 0) {
      this.logger.log(
        `TaskSync Outbox recovery recovered=${recovered.length} wakeups=${wakeups.length}`,
      );
    }
  }
}
