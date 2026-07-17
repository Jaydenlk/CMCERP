import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import type { TaskSyncWorkerConfig } from "../../config/external-integrations";
import { TASK_SYNC_OUTBOX_MAX_BATCH_SIZE } from "../../config/task-sync-worker.constants";
import {
  TASK_SYNC_WORKER_CONFIG,
  TaskSyncOutboxQueue,
} from "./task-sync-outbox.queue";
import { TaskSyncOutboxStore } from "./task-sync-outbox.store";
import {
  TASK_SYNC_TERMINAL_FAILURE_SINK,
  type TaskSyncTerminalFailureSink,
} from "./task-sync-terminal-failure.sink";
import {
  TASK_SYNC_SUCCESS_SINK,
  type TaskSyncSuccessSink,
} from "./task-sync-success.sink";

const TASK_SYNC_OUTBOX_RECOVERY_MAX_BATCHES = 10;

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
    @Inject(TASK_SYNC_TERMINAL_FAILURE_SINK)
    private readonly terminalFailures: TaskSyncTerminalFailureSink,
    @Inject(TASK_SYNC_SUCCESS_SINK)
    private readonly successes: TaskSyncSuccessSink,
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
    const maximumItems = Math.min(
      this.config.recoveryBatchSize * TASK_SYNC_OUTBOX_RECOVERY_MAX_BATCHES,
      TASK_SYNC_OUTBOX_MAX_BATCH_SIZE,
    );
    let recoveredCount = 0;
    let remainingItems = maximumItems;
    while (remainingItems > 0) {
      const batchSize = Math.min(
        this.config.recoveryBatchSize,
        remainingItems,
      );
      const recovered = await this.store.recoverExpiredLeases(
        batchSize,
      );
      for (const settlement of recovered) {
        if (settlement.status === "failed") {
          await this.terminalFailures.reportTerminalFailure(
            settlement.outboxId,
          );
        }
      }
      recoveredCount += recovered.length;
      remainingItems -= recovered.length;
      if (recovered.length < batchSize) break;
    }

    const wakeups = await this.store.listWakeups(maximumItems);
    for (
      let offset = 0;
      offset < wakeups.length;
      offset += this.config.recoveryBatchSize
    ) {
      const batch = wakeups.slice(
        offset,
        offset + this.config.recoveryBatchSize,
      );
      for (const wakeup of batch) await this.wakeups.enqueue(wakeup);
      if (batch.length < this.config.recoveryBatchSize) break;
    }
    await this.terminalFailures.reconcileMissedTerminalFailures(
      this.config.recoveryBatchSize,
    );
    await this.successes.reconcileMissedSuccessfulRuns(
      this.config.recoveryBatchSize,
    );
    if (recoveredCount > 0 || wakeups.length > 0) {
      this.logger.log(
        `TaskSync Outbox recovery recovered=${recoveredCount} wakeups=${wakeups.length}`,
      );
    }
  }
}
