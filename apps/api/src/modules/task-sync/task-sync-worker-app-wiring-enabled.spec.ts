// Task4F-S6：`app.module.ts` 对 `TaskSyncWorkerModule` 的 `TASK_SYNC_WORKER_ENABLED=true`
// 真实 boot 门禁测试——与同目录 `task-sync-worker-app-wiring-closed.spec.ts`
// （默认关闭态）互补，两个文件各自独立、各自只加载一次 `app.module.ts`（原因
// 见该文件头部注释：单文件内用 `jest.resetModules()` 重装配两态在本卡实测
// 直接挂起 >3 分钟，拆成两个各自单态的文件后问题消失）。
//
// 本文件必须在 `app.module.ts` 被首次求值**之前**把 `TASK_SYNC_WORKER_ENABLED`
// 等 env 设成目标值——但 ES `import` 语句会被提升到文件最前面执行，早于任何
// 其他顶层语句，所以无法用"先写 process.env.X=... 再 import app.module"这种
// 直觉写法达到目的。解法：`app.module.ts` 及其依赖的 `task-sync-outbox.*`
// 三个 token 类改用 `jest.requireActual()`（不提升，按代码位置真实执行同步
// `require`），放进 `beforeAll` 里、在设置好 env 之后才调用（原先试过原生
// `await import(...)`，本仓库 ts-jest 走 CJS 输出、未开
// `--experimental-vm-modules`，运行期直接 `TypeError: A dynamic import
// callback was invoked without --experimental-vm-modules`——`jest.requireActual`
// 是本仓库已有先例`task-sync-state-machine.spec.ts`验证过的同类"运行期按需
// 求值"手段，且是同步调用，不需要 dynamic import）；其余不依赖 env 的导入
// （`@nestjs/testing`、`ioredis`、`typeorm`）保持静态导入。整个文件从未调用
// `jest.resetModules()`，`app.module.ts` 只在这一个模块 registry 里求值一次，
// 不会出现"两份不同 @nestjs/common 实例"的元数据不匹配问题。
//
// 零外呼保证（比"用 mock 替身"更强——从配置到执行的整条链路上，没有任何一步
// 会发出真实 HTTP 请求，不管真的假的）：
//   - `sync_outbox` 表在本文件 boot 前后都确认为空（`beforeAll`/`afterAll`
//     各查一次真实 Postgres），说明 `TaskSyncOutboxRecoveryService.onApplicationBootstrap()`
//     的首次 `runOnce()`（`app.init()` 会等它跑完才 resolve）没有东西可回收
//     入队；没有 job 入队，`TaskSyncOutboxWorker.process()` 就不会被调用，
//     `TaskSyncFeishuExecutor.execute()` 不会被调用，
//     `FeishuClientProvider.getClients()`（懒加载，见 `feishu.module.ts`——
//     构造时不建立任何客户端/不发任何请求，第一次调用 `getClients()` 才建）
//     自然也不会被调用。
//   - Redis key 扫描（`redis-cli --scan --pattern "mediahub-task-sync:*"` 的
//     程序化等价物）额外证明 `TASK_SYNC_WORKER_BULL_PREFIX` 确实原样传到了
//     真实 BullMQ 层，不是只在 JS 对象里看着像传过去了。
import "reflect-metadata";
import type { INestApplication, Type } from "@nestjs/common";
import type { TestingModule } from "@nestjs/testing";
import { getQueueToken } from "@nestjs/bullmq";
import Redis from "ioredis";
import { DataSource } from "typeorm";
import { createSafeTestingModule } from "../../../test-support/safe-testing-module";
import { FEISHU_WRITE_QUEUE_NAME } from "../knowledge/queue/feishu-write-queue.constants";
import { FeishuWriteProcessor } from "../knowledge/queue/feishu-write.processor";
import {
  TASK_SYNC_RETRY_SECONDS_ENV,
  TASK_SYNC_WORKER_BULL_PREFIX,
} from "../../config/task-sync-worker.constants";
import type { TaskSyncOutboxQueue as TaskSyncOutboxQueueType } from "./task-sync-outbox.queue";
import type { TaskSyncOutboxRecoveryService as TaskSyncOutboxRecoveryServiceType } from "./task-sync-outbox-recovery.service";

// G64 收尾期间在同目录 `task-sync-worker-app-wiring-closed.spec.ts` 实测确认过
// 的同一条 teardown 竞态（noop 掉 `FeishuEventSubscriber` 后 teardown 变快，
// `KnowledgeModule` 里独立 `@Processor` `FeishuWriteProcessor` 的真实 BullMQ
// Worker 来不及关闭连接、进程退出前抛 `Error: Unhandled error. ([Error:
// Connection is closed.])` 崩溃，EXIT_CODE=1，非断言失败）：本文件单独跑时
// 因 `afterAll` 里额外的 `queryOutboxRowCount()` 查询 + it 用例里的真实 Redis
// `keys()` 扫描顺带占用了几十毫秒，恰好没触发（3/3 次复现未崩），但这是时序
// 竞态而非结构性安全，在全量集成段不同调度负载下无法保证同样侥幸——同款防御
// 性 override 一并加上，彻底消除这个真实 Worker（本文件断言从不依赖它）。
function buildNoopQueueMock(): Record<string, unknown> {
  return {
    add: async () => ({ id: "noop-job-id" }),
    getWaitingCount: async () => 0,
  };
}

// 本地 docker-compose 默认凭据（`docker-compose.yml` `POSTGRES_USER`/
// `POSTGRES_PASSWORD`/`POSTGRES_DB` 均默认 `mediahub`，非秘密），与
// `.env`/`.env.example` 的 `DATABASE_URL`/`REDIS_URL` 取值一致。只在 ambient
// 尚未提供时兜底，保证本文件在忘记按 docs/07 注入 env 的情况下依然自洽
// （不像"关"用例那样必须依赖 ambient——本文件用动态 import，有能力在
// `app.module.ts` 求值前把值钉死）。
const LOCAL_DATABASE_URL = "postgresql://mediahub:mediahub@localhost:5432/mediahub";
const LOCAL_REDIS_URL = "redis://localhost:6379";

if (!process.env.DATABASE_URL) process.env.DATABASE_URL = LOCAL_DATABASE_URL;
if (!process.env.REDIS_URL) process.env.REDIS_URL = LOCAL_REDIS_URL;
process.env.TASK_SYNC_WORKER_ENABLED = "true";
process.env.TASK_SYNC_RETRY_SECONDS = TASK_SYNC_RETRY_SECONDS_ENV;
process.env.TASK_SYNC_OUTBOX_LEASE_SECONDS = "120";
process.env.TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS = "90";
process.env.TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS = "30";
process.env.TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE = "100";

async function queryOutboxRowCount(): Promise<number> {
  const dataSource = new DataSource({
    type: "postgres",
    url: process.env.DATABASE_URL,
    entities: [],
    synchronize: false,
    logging: false,
  });
  await dataSource.initialize();
  try {
    const rows: Array<{ count: string }> = await dataSource.query(
      'SELECT count(*)::text AS count FROM "sync_outbox"',
    );
    return Number(rows[0]?.count ?? "0");
  } finally {
    await dataSource.destroy();
  }
}

describe("TaskSyncWorkerModule composition gating in app.module.ts — TASK_SYNC_WORKER_ENABLED=true (real boot)", () => {
  jest.setTimeout(30_000);

  let app: INestApplication;
  let moduleRef: TestingModule;
  let TaskSyncOutboxQueueClass: Type<TaskSyncOutboxQueueType>;
  let TaskSyncOutboxRecoveryServiceClass: Type<TaskSyncOutboxRecoveryServiceType>;
  let outboxCountBefore: number;

  beforeAll(async () => {
    outboxCountBefore = await queryOutboxRowCount();
    expect(outboxCountBefore).toBe(0); // 先决条件：没有遗留行会被 recovery 误捡走

    const appModule = jest.requireActual<typeof import("../../app.module")>(
      "../../app.module",
    );
    const queueModule = jest.requireActual<typeof import("./task-sync-outbox.queue")>(
      "./task-sync-outbox.queue",
    );
    const recoveryModule = jest.requireActual<
      typeof import("./task-sync-outbox-recovery.service")
    >("./task-sync-outbox-recovery.service");
    TaskSyncOutboxQueueClass = queueModule.TaskSyncOutboxQueue;
    TaskSyncOutboxRecoveryServiceClass = recoveryModule.TaskSyncOutboxRecoveryService;

    moduleRef = await createSafeTestingModule({
      imports: [appModule.AppModule],
    })
      .overrideProvider(getQueueToken(FEISHU_WRITE_QUEUE_NAME))
      .useValue(buildNoopQueueMock())
      .overrideProvider(FeishuWriteProcessor)
      .useValue({})
      .compile();
    app = moduleRef.createNestApplication();
    // app.init() 会等 onApplicationBootstrap()（含 TaskSyncOutboxRecoveryService
    // 的首次 runOnce()）完全跑完才 resolve；不抛出 = 真实 DI 图（executor 工厂
    // 依赖 DataSource+FeishuClientProvider、两个 useExisting sink 别名指向
    // TaskSyncModule 的真实单例）全部解析成功，无 UnknownDependenciesException。
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    const outboxCountAfter = await queryOutboxRowCount();
    // 零外呼的核心证据：boot 全程都没有任何 outbox 行被创建/被认领——没有
    // job 就不可能调用 executor.execute()，也就不可能调用
    // FeishuClientProvider.getClients() 发起真实 HTTP 请求。
    expect(outboxCountAfter).toBe(outboxCountBefore);
  });

  it("registers TaskSyncOutboxQueue (TaskSyncWorkerModule really entered the compiled graph)", () => {
    expect(
      moduleRef.get(TaskSyncOutboxQueueClass, { strict: false }),
    ).toBeInstanceOf(TaskSyncOutboxQueueClass);
  });

  it("registers TaskSyncOutboxRecoveryService with no DI resolution errors (executor factory + two useExisting sinks all resolved)", () => {
    expect(
      moduleRef.get(TaskSyncOutboxRecoveryServiceClass, { strict: false }),
    ).toBeInstanceOf(TaskSyncOutboxRecoveryServiceClass);
  });

  it("threads TASK_SYNC_WORKER_BULL_PREFIX into the real BullMQ/Redis layer (not just a JS object field)", async () => {
    const redis = new Redis(LOCAL_REDIS_URL, { lazyConnect: true });
    try {
      await redis.connect();
      const keys = await redis.keys(`${TASK_SYNC_WORKER_BULL_PREFIX}:*`);
      expect(keys.length).toBeGreaterThan(0);
    } finally {
      redis.disconnect();
    }
  });
});
