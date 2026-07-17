// Task4F-S6：`buildProductionTaskSyncWorkerModule()` 结构装配测试。
//
// 本文件不做真实 DI boot（那是 `task-sync-worker-app-wiring.spec.ts` 的职责，
// 真连本地 Postgres/Redis），而是用 `jest.spyOn(TaskSyncWorkerModule, "register")`
// 拦截真实静态方法调用（`spyOn` 默认仍会调用真实实现，只是额外记录调用参数），
// 直接断言喂给 `TaskSyncWorkerModule.register()` 的 options 对象——这样既不用
// 反射 BullMQ 内部 DynamicModule 形状（第三方库实现细节，脆弱），又能对
// bullPrefix/executor 工厂/两个 sink 别名 provider 的装配正确性做强断言：
// 任何一处改错（token 用错、bullPrefix 手滑、executor 工厂参数顺序错），本
// 文件的测试会直接变红。
import { DataSource } from "typeorm";
import type { TaskSyncWorkerConfig } from "../../config/external-integrations";
import { TASK_SYNC_WORKER_BULL_PREFIX } from "../../config/task-sync-worker.constants";
import { FeishuModule } from "../integrations/feishu/feishu.module";
import { TaskSyncBinding } from "./entities/task-sync-binding.entity";
import {
  TaskSyncBindingIdentityStore,
  TaskSyncFeishuExecutor,
} from "./task-sync-feishu.executor";
import { TASK_SYNC_OUTBOX_EXECUTION_PORT } from "./task-sync-outbox-contracts";
import {
  TASK_SYNC_SUCCESS_SINK,
  TaskSyncSuccessSinkService,
} from "./task-sync-success.sink";
import {
  TASK_SYNC_TERMINAL_FAILURE_SINK,
  TaskSyncTerminalFailureSinkService,
} from "./task-sync-terminal-failure.sink";
import { TaskSyncModule } from "./task-sync.module";
import { TaskSyncWorkerModule } from "./task-sync-worker.module";
import { buildProductionTaskSyncWorkerModule } from "./task-sync-worker-production.composition";

const FAKE_CONFIG: TaskSyncWorkerConfig = Object.freeze({
  redisUrl: new URL("redis://composition-spec.invalid:6379/0"),
  retrySeconds: Object.freeze([60, 300, 1800]),
  leaseSeconds: 120,
  executionTimeoutSeconds: 90,
  recoveryIntervalSeconds: 30,
  recoveryBatchSize: 100,
});

describe("buildProductionTaskSyncWorkerModule", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("registers TaskSyncWorkerModule with the dedicated non-default Bull prefix constant", () => {
    const registerSpy = jest.spyOn(TaskSyncWorkerModule, "register");

    buildProductionTaskSyncWorkerModule(FAKE_CONFIG);

    expect(registerSpy).toHaveBeenCalledTimes(1);
    const options = registerSpy.mock.calls[0][0];
    // 与全仓其余 BullMQ 装配（`knowledge.module.ts` 的 `feishu-writes` 队列，
    // 依赖 BullMQ 默认前缀 "bull"）刻意不同——见 `task-sync-worker.constants.ts`
    // 头部注释的取值理由。mutation 检验：把 bullPrefix 手滑成 "bull" 或空串，
    // 本断言必变红（空串还会额外触发 `TaskSyncWorkerModule.register()` 内部
    // `requirePrefix()` 直接抛错）。
    expect(options.bullPrefix).toBe(TASK_SYNC_WORKER_BULL_PREFIX);
    expect(options.bullPrefix).toBe("mediahub-task-sync");
    expect(options.bullPrefix).not.toBe("bull");
    expect(options.bullPrefix.length).toBeGreaterThan(0);
  });

  it("passes the caller-provided config through unchanged (identity, not a copy)", () => {
    const registerSpy = jest.spyOn(TaskSyncWorkerModule, "register");

    buildProductionTaskSyncWorkerModule(FAKE_CONFIG);

    const options = registerSpy.mock.calls[0][0];
    expect(options.config).toBe(FAKE_CONFIG);
  });

  it("imports FeishuModule and TaskSyncModule (in that order) for the executor/sink dependencies", () => {
    const registerSpy = jest.spyOn(TaskSyncWorkerModule, "register");

    buildProductionTaskSyncWorkerModule(FAKE_CONFIG);

    const options = registerSpy.mock.calls[0][0];
    expect(options.imports).toEqual([FeishuModule, TaskSyncModule]);
  });

  it("wires the terminal-failure and success sinks to the real TaskSyncModule singletons via useExisting", () => {
    const registerSpy = jest.spyOn(TaskSyncWorkerModule, "register");

    buildProductionTaskSyncWorkerModule(FAKE_CONFIG);

    const options = registerSpy.mock.calls[0][0];
    expect(options.terminalFailureSinkProvider).toEqual({
      provide: TASK_SYNC_TERMINAL_FAILURE_SINK,
      useExisting: TaskSyncTerminalFailureSinkService,
    });
    expect(options.successSinkProvider).toEqual({
      provide: TASK_SYNC_SUCCESS_SINK,
      useExisting: TaskSyncSuccessSinkService,
    });
  });

  it("builds a real TaskSyncFeishuExecutor from the DataSource-backed repository and the injected Feishu client", async () => {
    const registerSpy = jest.spyOn(TaskSyncWorkerModule, "register");

    buildProductionTaskSyncWorkerModule(FAKE_CONFIG);

    const options = registerSpy.mock.calls[0][0];
    expect(options.executorProvider.provide).toBe(TASK_SYNC_OUTBOX_EXECUTION_PORT);
    if (!("useFactory" in options.executorProvider)) {
      throw new Error("executorProvider must be a useFactory provider");
    }
    expect(options.executorProvider.inject).toEqual([
      DataSource,
      expect.anything(),
    ]);

    const fakeRepository = { fake: "repository" };
    const getRepository = jest.fn().mockReturnValue(fakeRepository);
    const fakeDataSource = { getRepository } as unknown as DataSource;
    const fakeFeishuClientProvider = { fake: "feishu-client-provider" };

    const executor = options.executorProvider.useFactory(
      fakeDataSource,
      fakeFeishuClientProvider,
    );

    // 零真实网络：这里没有调用 `feishu.getClients()`（`FeishuClientProvider`
    // 是懒加载的，见 `feishu.module.ts`），只是把 provider 引用交给 executor
    // 持有；executor 内部要等真的有 job 时才会调用它。
    expect(executor).toBeInstanceOf(TaskSyncFeishuExecutor);
    expect(getRepository).toHaveBeenCalledTimes(1);
    expect(getRepository).toHaveBeenCalledWith(TaskSyncBinding);
    // executor 内部保存的 bindings store 必须是真实 TaskSyncBindingIdentityStore
    // （不是裸 repository），否则 `loadBindingIdentity()` 的 select 投影逻辑
    // 会被跳过。用 `instanceof` 判类型足够，不需要暴露内部字段为 public。
    const bindings = (executor as unknown as { bindings: unknown }).bindings;
    expect(bindings).toBeInstanceOf(TaskSyncBindingIdentityStore);
  });
});
