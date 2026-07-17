// S6（生产 composition）：把 `TaskSyncWorkerModule.register()` 接线到真实
// 生产依赖——S2 落地的生产 executor `task-sync-feishu.executor.ts`、S4 落地
// 的 finalizer/success sink 真接线（`TaskSyncSuccessSinkService`）、既有的
// `TaskSyncTerminalFailureSinkService`（incident 上报）。本文件是唯一一处
// 把这四样东西拼在一起的地方，`app.module.ts` 只在
// `TASK_SYNC_WORKER_ENABLED=true` 时调用 `buildProductionTaskSyncWorkerModule()`
// （见该文件头部注释），默认关闭时本文件完全不会被求值，不产生任何副作用。
//
// 依赖解决方式说明（为什么不需要 `TypeOrmModule.forFeature([TaskSyncBinding])`）：
// `TaskSyncFeishuExecutor` 依赖的 `TaskSyncBindingIdentityStore` 构造函数只
// 接受一个已解析好的 `Repository<TaskSyncBinding>`（`task-sync-feishu.executor.ts`
// 里该类用 `@InjectRepository(TaskSyncBinding)` 装饰构造参数，但装饰器只是
// DI 元数据，手工 `new` 不受影响）。本文件在 `executorProvider` 工厂里直接用
// 全局可注入的 `DataSource`（`TypeOrmModule.forRoot()` 内部创建的
// `TypeOrmCoreModule` 标记为 `@Global()`，全应用范围可注入，`TaskSyncOutboxStore`/
// `TaskSyncSuccessSinkService` 已是这个先例）调 `dataSource.getRepository(TaskSyncBinding)`
// 手工构造，避免再声明一个只为了拿 repository token 的小模块——更少的装配
// 层级，同样的真实数据源。
//
// `TASK_SYNC_TERMINAL_FAILURE_SINK`/`TASK_SYNC_SUCCESS_SINK` 两个别名 provider
// 用 `useExisting` 指回 `TaskSyncModule`（已在 `app.module.ts` 的
// `PERSISTENT_DOMAIN_MODULES` 常驻装配）导出的单例服务——同
// `announcement.module.ts` 的 `useExisting: AnnouncementDeliveryStatsService`
// 先例，跨模块复用同一个已装配好、已被真实生产路径依赖的单例，而不是重新
// `new` 一份影子实例。
import type { DynamicModule } from "@nestjs/common";
import { DataSource } from "typeorm";
import type { TaskSyncWorkerConfig } from "../../config/external-integrations";
import { TASK_SYNC_WORKER_BULL_PREFIX } from "../../config/task-sync-worker.constants";
import {
  FeishuClientProvider,
  FeishuModule,
} from "../integrations/feishu/feishu.module";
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

export function buildProductionTaskSyncWorkerModule(
  config: TaskSyncWorkerConfig,
): DynamicModule {
  return TaskSyncWorkerModule.register({
    config,
    bullPrefix: TASK_SYNC_WORKER_BULL_PREFIX,
    imports: [FeishuModule, TaskSyncModule],
    executorProvider: {
      provide: TASK_SYNC_OUTBOX_EXECUTION_PORT,
      useFactory: (dataSource: DataSource, feishu: FeishuClientProvider) =>
        new TaskSyncFeishuExecutor(
          new TaskSyncBindingIdentityStore(
            dataSource.getRepository(TaskSyncBinding),
          ),
          feishu,
        ),
      inject: [DataSource, FeishuClientProvider],
    },
    terminalFailureSinkProvider: {
      provide: TASK_SYNC_TERMINAL_FAILURE_SINK,
      useExisting: TaskSyncTerminalFailureSinkService,
    },
    successSinkProvider: {
      provide: TASK_SYNC_SUCCESS_SINK,
      useExisting: TaskSyncSuccessSinkService,
    },
  });
}
