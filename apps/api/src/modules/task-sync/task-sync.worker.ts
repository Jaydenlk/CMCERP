import { randomUUID } from "node:crypto";
import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Inject } from "@nestjs/common";
import type { Job } from "bullmq";
import type { TaskSyncWorkerConfig } from "../../config/external-integrations";
import {
  TASK_SYNC_OUTBOX_EXECUTION_PORT,
  classifyTaskSyncOutboxExecutionError,
  isTaskSyncOutboxAttempt,
  requireTaskSyncOutboxExecutionResult,
  requireTaskSyncOutboxJob,
  TaskSyncOutboxExecutionError,
  type TaskSyncOutboxExecutionPort,
} from "./task-sync-outbox-contracts";
import {
  TASK_SYNC_OUTBOX_BULL_CONFIG_KEY,
  TASK_SYNC_OUTBOX_QUEUE_NAME,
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

function requireNextAttempt(attempt: number): 2 | 3 | 4 {
  const candidate = attempt + 1;
  if (!isTaskSyncOutboxAttempt(candidate) || candidate === 1) {
    throw new Error("TaskSync Outbox retry settlement has no next attempt");
  }
  return candidate;
}

async function executeWithTimeout(
  executor: TaskSyncOutboxExecutionPort,
  claim: NonNullable<
    Awaited<ReturnType<TaskSyncOutboxStore["claimOne"]>>
  >["claim"],
  timeoutSeconds: number,
): Promise<ReturnType<typeof requireTaskSyncOutboxExecutionResult>> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  const timeoutError = TaskSyncOutboxExecutionError.create({
    source: "local",
    kind: "execution_timeout",
  });
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(timeoutError);
    }, timeoutSeconds * 1_000);
  });
  try {
    try {
      const result = await Promise.race([
        executor.execute(claim, controller.signal),
        timeout,
      ]);
      if (timedOut) throw timeoutError;
      return requireTaskSyncOutboxExecutionResult(result);
    } catch (error) {
      if (timedOut) throw timeoutError;
      throw error;
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

@Processor({
  name: TASK_SYNC_OUTBOX_QUEUE_NAME,
  configKey: TASK_SYNC_OUTBOX_BULL_CONFIG_KEY,
})
export class TaskSyncOutboxWorker extends WorkerHost {
  constructor(
    private readonly store: TaskSyncOutboxStore,
    private readonly wakeups: TaskSyncOutboxQueue,
    @Inject(TASK_SYNC_OUTBOX_EXECUTION_PORT)
    private readonly executor: TaskSyncOutboxExecutionPort,
    @Inject(TASK_SYNC_WORKER_CONFIG)
    private readonly config: TaskSyncWorkerConfig,
    @Inject(TASK_SYNC_TERMINAL_FAILURE_SINK)
    private readonly terminalFailures: TaskSyncTerminalFailureSink,
    @Inject(TASK_SYNC_SUCCESS_SINK)
    private readonly successes: TaskSyncSuccessSink,
  ) {
    super();
  }

  async process(job: Job<unknown, unknown, string>): Promise<void> {
    const wakeup = requireTaskSyncOutboxJob(job.name, job.data);
    const claimed = await this.store.claimOne(
      wakeup.outboxId,
      wakeup.expectedAttempt,
      randomUUID(),
      this.config.leaseSeconds,
    );
    if (!claimed) return;

    let result: ReturnType<typeof requireTaskSyncOutboxExecutionResult>;
    try {
      result = await executeWithTimeout(
        this.executor,
        claimed.claim,
        this.config.executionTimeoutSeconds,
      );
    } catch (error) {
      const settlement = await this.store.settleFailure(
        claimed.claim.outboxId,
        claimed.claim.expectedAttempt,
        claimed.claim.fencingToken,
        classifyTaskSyncOutboxExecutionError(error),
      );
      if (settlement?.status === "retry_wait" && settlement.nextAttemptAt) {
        await this.wakeups.enqueue({
          outboxId: settlement.outboxId,
          expectedAttempt: requireNextAttempt(settlement.attempt),
          dbNow: settlement.dbNow,
          nextAttemptAt: settlement.nextAttemptAt,
        });
      }
      if (settlement?.status === "failed") {
        await this.terminalFailures.reportTerminalFailure(
          settlement.outboxId,
        );
      }
      return;
    }
    const settlement = await this.store.settleSuccess(
      claimed.claim.outboxId,
      claimed.claim.expectedAttempt,
      claimed.claim.fencingToken,
      result.receipt,
      result.providerRequestId,
    );
    if (settlement?.status === "succeeded") {
      await this.successes.reportSuccessfulSettlement(settlement.outboxId);
    }
  }
}
