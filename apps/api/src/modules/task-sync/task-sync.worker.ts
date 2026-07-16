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

// 波P③容器资源预算——本 worker **刻意维持 BullMQ 默认 `concurrency: 1`**
// （不显式覆盖），记录评估结论而非留空：
//   1) 曾试验性设为 3（"I/O 密集型外呼，2 核可承受更高并发"的直觉），但
//      `task-sync-outbox-worker.spec.ts`"delivers duplicate transport jobs
//      to two real workers"用例（第704行起）红了——该用例的正确性断言依赖
//      "每个 Worker 实例同时只处理 1 个 job"这一前提（用两个独立 Worker
//      验证 PostgreSQL claim 谓词而非 Bull 层面去重同一批任务），并发>1
//      时单个 Worker 实例可能连续抢到本该分给另一实例的 job，使断言的
//      "每个实例各处理一个"不再成立。
//   2) 按 docs/15 §2"改完五步"：本卡改动不得让既有测试变红去将就新配置，
//      现有测试是对 fencing token/claim 谓词并发安全性的真实验证，其
//      "1 worker=1 并发槽"前提是设计选择的一部分，不是本卡该动的范围。
//   3) 水平扩展路径仍然存在：需要更高吞吐时应加**多个独立 Worker 进程/
//      副本**（该模式已被本测试用例验证安全），而非在单进程内加大
//      concurrency——两者对本 worker 都能提升吞吐，但前者经过测试验证，
//      后者未经验证且与现有测试断言冲突。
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
    await this.store.settleSuccess(
      claimed.claim.outboxId,
      claimed.claim.expectedAttempt,
      claimed.claim.fencingToken,
      result.receipt,
      result.providerRequestId,
    );
  }
}
