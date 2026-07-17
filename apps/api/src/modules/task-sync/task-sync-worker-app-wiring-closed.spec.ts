// Task4F-S6：`app.module.ts` 对 `TaskSyncWorkerModule` 的默认关闭态真实 boot
// 门禁测试——这是系统第一次真的向飞书发起写请求的开关，"默认关闭"这条铁律
// 必须有真实 DI 图作证据，不能只靠读代码自证。
//
// 设计刻意保持"全静态 import、零 env 运行期改写"，与本仓库既有
// `health.spec.ts` 完全同一姿势（同样 `import { AppModule } from "../../app.module"`
// + `Test.createTestingModule({ imports: [AppModule] })` + 真实 Postgres/Redis）：
// `TASK_SYNC_WORKER_ENABLED` 从未出现在 `.env`/`.env.example` 里，ambient 环境
// 天然就是"未设置"，这正是本文件要验证的默认态，不需要也不应该在文件内伪造
// 覆盖它（"开"态另开一个独立文件 `task-sync-worker-app-wiring-enabled.spec.ts`，
// 用动态 import 规避 ES import 提升——两态混在同一个文件、用
// `jest.resetModules()`/`jest.isolateModules()` 重新求值曾在本卡实测直接
// 挂起 >3 分钟：`jest.resetModules()` 默认连 node_modules 一起重置，导致
// `AppModule` 用重新 require 出的一份 `@nestjs/common` 装饰，而本文件顶部
// `Test`/`TestingModule` 却来自另一份未重置的 `@nestjs/common`——两份实例的
// 装饰器元数据 Symbol 不是同一个，`Test.createTestingModule()` 读不到正确的
// `@Module()` 元数据，陷入未知挂起状态。拆成两个各自全静态/全动态、只加载
// 一次 `app.module.ts` 的独立文件后问题消失，且这也更贴近本仓库对
// "两种环境态各开一个 describe" 的既有约定，比在单文件里做运行期重装配更
// 简单可靠）。
//
// 真实本地 Postgres/Redis：docker-compose.yml 默认凭据，非秘密——
// `mediahub:mediahub@localhost:5432/mediahub` 与 `redis://localhost:6379`，
// 与 `.env`/`.env.example` 一致，需要 leader/CI 按 docs/07 附录在跑门禁前把
// `mediahub/.env` 注入进程环境（本文件不 fallback 硬编码 DATABASE_URL，因为
// 静态 import 无法在 import 之前插入代码改写 env——顶部 `beforeAll` 只能做
// 前置断言，不能改变 `app.module.ts` 已经用什么 env 装配完毕的既成事实）。
import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import type { TestingModule } from "@nestjs/testing";
import { getQueueToken } from "@nestjs/bullmq";
import { AppModule } from "../../app.module";
import { createSafeTestingModule } from "../../../test-support/safe-testing-module";
import { FEISHU_WRITE_QUEUE_NAME } from "../knowledge/queue/feishu-write-queue.constants";
import { FeishuWriteProcessor } from "../knowledge/queue/feishu-write.processor";
import { TaskSyncOutboxQueue } from "./task-sync-outbox.queue";
import { TaskSyncOutboxRecoveryService } from "./task-sync-outbox-recovery.service";
import { TaskSyncOutboxStore } from "./task-sync-outbox.store";

// G64 收尾期间实测发现（非本文件原有 helper 迁移范围之外新增行为——是
// `createSafeTestingModule()` 迁移后暴露的既有 teardown 竞态，逐行记录）：
// noop 掉 `FeishuEventSubscriber` 之后，本文件不再等真实飞书 WS 握手/关闭
// （原先约 5.3s），boot+teardown 整体变快到约 2.5s，`app.close()` resolve 后
// 进程几乎立刻尝试自然退出——这反而让 `KnowledgeModule` 里 `FeishuWriteProcessor`
// 这个独立 `@Processor`（`BullExplorer.registerWorkers()` 在 onModuleInit 建立的
// 真实 BullMQ Worker+Redis 连接）没有足够时间把 close() 走完，process 退出前
// 一个异步 'error' 事件（`Error: Unhandled error. ([Error: Connection is
// closed.])`，来自 bullmq `worker.js`/`redis-connection.js`）才触发，Node 对
// 无监听器的 EventEmitter 'error' 直接抛未捕获异常崩进程（EXIT_CODE=1，非
// 断言失败——`Tests: 3 passed, 3 total` 已经打印在崩溃之前）。实测确定性
// 复现 5/5 次（非 flaky），迁移前（真实 WS 慢速 teardown 掩盖了这条竞态）
// 5/5 次都不崩。修法与 `c4-file-binding.spec.ts`/`privacy-sweep.spec.ts` 同款
// 既有先例：直接 override 掉 `FeishuWriteProcessor` 与其队列 token，真实
// BullMQ Worker 从未被创建，这条异步尾巴从根上消失。
function buildNoopQueueMock(): Record<string, unknown> {
  return {
    add: async () => ({ id: "noop-job-id" }),
    getWaitingCount: async () => 0,
  };
}

describe("TaskSyncWorkerModule composition gating in app.module.ts — default closed (real boot)", () => {
  // 真实 Postgres 连接 + 完整 `PERSISTENT_DOMAIN_MODULES`（20+ 模块）装配，
  // 对齐 `health.spec.ts` 同款真实持久化 boot 实测约 4.8s 的量级，给同样的
  // 30s 安全余量（该文件头部注释记录过并发门禁下的时序抖动）。
  jest.setTimeout(30_000);

  let app: INestApplication;
  let moduleRef: TestingModule;

  beforeAll(async () => {
    if (process.env.TASK_SYNC_WORKER_ENABLED !== undefined) {
      throw new Error(
        "本文件验证的是 TASK_SYNC_WORKER_ENABLED 缺省（未设置）时的默认关闭态；" +
          `当前 ambient 环境已显式设置为 ${JSON.stringify(process.env.TASK_SYNC_WORKER_ENABLED)}，` +
          "这会污染本用例的前提条件——请勿在跑本文件的进程里设置该变量。",
      );
    }
    if (!process.env.DATABASE_URL || !process.env.REDIS_URL) {
      throw new Error(
        "本文件需要真实 DATABASE_URL/REDIS_URL（docs/07 附录：跑门禁前注入 mediahub/.env）" +
          "才能验证「持久化已配置、开关仍默认关闭」这条与「persistence 未配置所以什么都没装」" +
          "不同的判据——当前两者未设置，无法区分是开关的功劳还是持久化分支整体未装配。",
      );
    }

    moduleRef = await createSafeTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(getQueueToken(FEISHU_WRITE_QUEUE_NAME))
      .useValue(buildNoopQueueMock())
      .overrideProvider(FeishuWriteProcessor)
      .useValue({})
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("assembles the persistent domain modules (proves the persistence branch, not the flag, is what's under test)", () => {
    expect(
      moduleRef.get(TaskSyncOutboxStore, { strict: false }),
    ).toBeInstanceOf(TaskSyncOutboxStore);
  });

  it("does NOT register TaskSyncOutboxQueue — TaskSyncWorkerModule never enters the compiled graph", () => {
    expect(() =>
      moduleRef.get(TaskSyncOutboxQueue, { strict: false }),
    ).toThrow();
  });

  it("does NOT register TaskSyncOutboxRecoveryService — no recovery loop, no BullMQ worker, zero possibility of a Feishu call", () => {
    expect(() =>
      moduleRef.get(TaskSyncOutboxRecoveryService, { strict: false }),
    ).toThrow();
  });
});
