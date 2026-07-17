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

// 波P③容器资源预算——2026-07-16 返修（G50，见 AUDIT-波P.md）：
//
// 【返修前的问题，已核实并修正】旧版注释以确定语气声称"concurrency 设3→
// task-sync-outbox-worker.spec.ts 的双worker用例变红,故回退1"。核实发现
// 两个问题：
//   1) 旧代码的 `@Processor({ name, configKey })` 是**单参数写法**——读
//      `@nestjs/bullmq@11.0.4` 源码（`bull-processor.interfaces.d.ts`）确认
//      单参数 `ProcessorOptions` 类型只有 `name`/`scope`/`configKey` 三个
//      字段，没有 `concurrency`。`concurrency` 只能通过**第二个参数**
//      `workerOptions`（`processor.decorator.js` 里单独 `SetMetadata` 成
//      `WORKER_METADATA`）传递，`bull.explorer.js` 的 `registerWorkers()`
//      读取 `getWorkerOptionsMetadata()` 后原样 `...options` 展开进真实
//      `new Worker(queueName, processor, {...options})` 构造函数。旧写法
//      即使加了 `concurrency` 字段也根本不会生效，等于从未真正测试过
//      "concurrency=3 时会怎样"。
//   2) 用修正后的两参数写法重新验证（`@Processor(options, { concurrency })`），
//      对 concurrency=3 和 concurrency=10 各跑多轮，
//      `task-sync-outbox-worker.spec.ts`"delivers duplicate transport jobs
//      to two real workers"用例均未变红——该用例断言的是"两个独立 Worker
//      **实例**各自领到一个 job"，这由 Redis 层的阻塞拉取在两个 job/两个
//      worker 场景下保证，与单个 Worker 实例内部"同时处理几个 job"的
//      `concurrency` 参数是两个不同维度，没有观察到冲突。
//
// 【结论】旧注释"实测变红故回退1"的具体结论不成立，已删除。以下是修正后
// 基于真实证据的并发取值决策：
//
// `TASK_SYNC_OUTBOX_CONCURRENCY = 2`。依据：
//   - 部署目标是单机 2C + 约 4GB 内存（docs/14 §59/§70 拍板基准，同
//     `pg-pool.ts`/`docker-compose.prod.yml` 头注释引用的同一基准），
//     供几十人规模使用；
//   - 本 worker 每个 job 按接口契约设计为 I/O 密集型（`executor.execute()`
//     的入参/出参形状即 `TaskSyncOutboxExecutionPort`，接飞书 Provider API；
//     2026-07-17 Task4F-S6 更新：生产 `TaskSyncOutboxExecutionPort` 实现
//     `task-sync-feishu.executor.ts`（S2 落地）现已可通过
//     `app.module.ts` 的 `TASK_SYNC_WORKER_ENABLED` 环境变量开关接线（见
//     `task-sync-worker-production.composition.ts`），但**默认关闭**
//     （缺省/非 "true" 即关，`resolveTaskSyncWorkerEnabled()`）——本条注释
//     写下时的原始结论"当前不实际发生任何外呼"在默认配置下依然成立，只有
//     运维显式设置该环境变量为 "true" 后才会真正发生外呼，详见
//     `DELIVERY-4F-S6.md`/`RUNBOOK.md`），中间穿插少量 PostgreSQL 短事务
//     （`claimOne`/`settleSuccess`/`settleFailure`），预期不占满 CPU，
//     属于"等待 I/O 时可以处理另一个 job"的典型场景；
//   - 与本仓库同机型、同"I/O 密集型外呼飞书"场景下已落地并经审计 PASS 的
//     `feishu-write.processor.ts`（`FEISHU_WRITE_CONCURRENCY = 2`）取相同
//     值，作为同类工作负载的一致基线，而非另起一个未经检验的新数字；
//   - PostgreSQL 连接池总预算 `resolvePgPoolMax()` 默认 10（见
//     `apps/api/src/config/pg-pool.ts`），2 个并发槽位对该预算影响很小
//     （每个 job 的 PG 查询是短事务，不会长期占用连接）；
//   - 本项目暂无该外部 Provider 的官方 QPS 配额文档可引用（`feishu-api.types.ts`
//     只对 429/`rate_limited` 响应做重试分类，未记录具体配额数字），因此
//     不编造一个具体 QPS 上限；2 是"不明确外部配额时的保守起点"，若后续
//     联调获得真实配额数据，应据此复核（配额收紧则降、配额宽松且有压测
//     证据支持则可提高，两种情形都需要真实证据而非直觉）。
//   - 水平扩展路径依然保留：需要更高吞吐时可加多个独立 Worker 进程/副本
//     （已被"两个独立 Worker 实例各领一个 job"这条测试验证安全）。
const TASK_SYNC_OUTBOX_CONCURRENCY = 2;

@Processor(
  {
    name: TASK_SYNC_OUTBOX_QUEUE_NAME,
    configKey: TASK_SYNC_OUTBOX_BULL_CONFIG_KEY,
  },
  { concurrency: TASK_SYNC_OUTBOX_CONCURRENCY },
)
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
