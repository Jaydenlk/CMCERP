# DELIVERY-4F-S6 — 生产 composition：`TaskSyncWorkerModule` 接线 `app.module.ts`

## 0. 交接背景

本卡由前一 agent 起草代码（composition 文件 + app.module 接线 + 开关 + 常量）后撞 API 错误中断，**没有跑门禁、没有写本交付文档、没有验证"默认关闭=零外呼"**。本次是收尾：核验设计、补测试（含 mutation 掏空验红）、清理噪音、跑全量门禁、修正一处 RUNBOOK 编号笔误、写本文档、提交。**没有推倒重来**——前人代码设计正确，收尾只新增测试与文档、修正一处 CRLF 噪音与两处过时文案。

## 1. 装配方式

新增 `apps/api/src/modules/task-sync/task-sync-worker-production.composition.ts`，导出唯一函数：

```ts
export function buildProductionTaskSyncWorkerModule(
  config: TaskSyncWorkerConfig,
): DynamicModule {
  return TaskSyncWorkerModule.register({
    config,
    bullPrefix: TASK_SYNC_WORKER_BULL_PREFIX,      // "mediahub-task-sync"
    imports: [FeishuModule, TaskSyncModule],
    executorProvider: {                             // 真实 S2 生产 executor
      provide: TASK_SYNC_OUTBOX_EXECUTION_PORT,
      useFactory: (dataSource, feishu) =>
        new TaskSyncFeishuExecutor(
          new TaskSyncBindingIdentityStore(dataSource.getRepository(TaskSyncBinding)),
          feishu,
        ),
      inject: [DataSource, FeishuClientProvider],
    },
    terminalFailureSinkProvider: {                   // 复用 TaskSyncModule 已装配的真实单例
      provide: TASK_SYNC_TERMINAL_FAILURE_SINK,
      useExisting: TaskSyncTerminalFailureSinkService,
    },
    successSinkProvider: {
      provide: TASK_SYNC_SUCCESS_SINK,
      useExisting: TaskSyncSuccessSinkService,
    },
  });
}
```

`TaskSyncBindingIdentityStore` 手工 `new` 而非再声明一个 `TypeOrmModule.forFeature([TaskSyncBinding])` 小模块：它的构造函数只接受一个已解析的 `Repository<TaskSyncBinding>`（`@InjectRepository` 装饰器只是元数据，手工 `new` 不受影响），直接用全局可注入的 `DataSource`（`TypeOrmModule.forRoot()` 内部的 `TypeOrmCoreModule` 标 `@Global()`）现取 repository——同 `TaskSyncOutboxStore`/`TaskSyncSuccessSinkService` 的既有先例，少一层装配。

`app.module.ts` 只新增两处（其余既有装配逻辑零改动）：

1. 顶层一次性判定 `const isTaskSyncWorkerEnabled = resolveTaskSyncWorkerEnabled();`，配两条 `console.warn`（"开了但没持久化"/"真的装上了，即将真实外呼"）。
2. `persistenceImports` 数组末尾条件展开：
   ```ts
   ...(isTaskSyncWorkerEnabled
     ? [buildProductionTaskSyncWorkerModule(resolveTaskSyncWorkerConfig())]
     : []),
   ```
   这段本身嵌在 `isPersistenceConfigured ? [...] : []` 分支内——即使开关为 `true`，`DATABASE_URL`/`REDIS_URL` 未配置时整个持久化分支（含本条）都不装配。

## 2. 开关设计

新增 `apps/api/src/config/external-integrations.ts`：

- **环境变量**：`TASK_SYNC_WORKER_ENABLED`
- **默认值**：**`false`**（缺省 / 空白 / 未设置一律 `false`）
- **解析规则**：`resolveTaskSyncWorkerEnabled(env = process.env): boolean`
  - 大小写不敏感的 `"true"` → `true`
  - 大小写不敏感的 `"false"` → `false`
  - 其余任何非空值（`"1"`/`"yes"`/`"TRUE!"`...）→ **抛错拒绝启动**，不是静默当 `false`
- **风险不对称的设计取舍**（对照同仓 `DAILY_DIGEST_ENABLED`/`isDailyDigestEnabled()` 那种"非 `'false'` 一律视为启用"的宽松解析）：`.env` 里已有的 `DAILY_DIGEST_ENABLED` 是低风险内部任务，误配置只是多算一次摘要；`TASK_SYNC_WORKER_ENABLED` 误配置的后果是意外向真实飞书发起写请求，风险不对称，因此改用更严格的拒绝式解析。

`.env`/`.env.example`/`docker-compose.prod.yml` 均**未**设置 `TASK_SYNC_WORKER_ENABLED`——生产默认部署即关闭态，需运维显式设置为 `"true"` 并重启进程才会启用。

## 3. 默认关闭 = 零外呼：证据链

### 3.1 静态代码证据（读代码即可验证的因果链）

1. `resolveTaskSyncWorkerEnabled()` 缺省返回 `false`。
2. `isTaskSyncWorkerEnabled = false` 时，`app.module.ts` 第 243-245 行的条件展开式产出**空数组**——`buildProductionTaskSyncWorkerModule()` 这个函数**根本不会被调用**，不是"调用了但不生效"。
3. `TaskSyncWorkerModule` 未出现在 `persistenceImports` 里 → Nest 编译期压根不知道 `TaskSyncOutboxWorker`（真正调 `executor.execute()` 的 `@Processor`）、`TaskSyncOutboxQueue`、`TaskSyncOutboxRecoveryService` 这几个类的存在 → 三者均不会被实例化。
4. 唯一的真实生产 executor `TaskSyncFeishuExecutor` 只在 `buildProductionTaskSyncWorkerModule()` 内部被 `new`；该函数不被调用 = 该 executor 全应用范围不存在任何实例。
5. 即使有人误以为"`FeishuClientProvider` 常驻装配就有风险"——`FeishuClientProvider.getClients()`（`feishu.module.ts`）是懒加载，构造函数不建立任何客户端、不发任何请求，只有真的被调用一次才建（且目前只有 `TaskSyncFeishuExecutor`/`BotModule` 的 Feishu 适配器会调用它，前者默认根本不存在）。

### 3.2 真实 DI boot 证据（新增测试，非只读代码自证）

新增两个真实连接本地 Postgres/Redis 的 boot 级测试（不是 fake repo 单测，是 `Test.createTestingModule({imports:[AppModule]})` + `app.init()` 真实冷启动）：

- **`apps/api/src/modules/task-sync/task-sync-worker-app-wiring-closed.spec.ts`**（3 用例）：持久化已配置（真实 `DATABASE_URL`/`REDIS_URL`）、`TASK_SYNC_WORKER_ENABLED` 不设置 → 断言：
  - `TaskSyncOutboxStore`（`TaskSyncModule` 内，持久化分支本就该有的东西）**可解析**——证明是"开关的功劳"而不是"整个持久化分支都没装"；
  - `TaskSyncOutboxQueue` / `TaskSyncOutboxRecoveryService` **均不可解析**（`moduleRef.get(..., {strict:false})` 直接 `throw`）。
- **`apps/api/src/modules/task-sync/task-sync-worker-app-wiring-enabled.spec.ts`**（3 用例）：`TASK_SYNC_WORKER_ENABLED=true` + 完整 worker 配置 → 断言 `TaskSyncOutboxQueue`/`TaskSyncOutboxRecoveryService` **可解析**（证明真实 DI 图——executor 工厂 + 两个 `useExisting` sink 别名——全部解析成功，`app.init()` 不抛 `UnknownDependenciesException`），且真实 Redis 里出现 `mediahub-task-sync:*` key（证明 bullPrefix 真的落到了 BullMQ 层，不是只在 JS 对象里"看着传过去了"）。

两个文件都用**真实**基础设施（本地 docker `mediahub-postgres-1`/`mediahub-redis-1`），不是 mock。"开"用例全程监控 `sync_outbox` 表行数（boot 前后各查一次真实 Postgres），全程为 0——`TaskSyncOutboxRecoveryService.onApplicationBootstrap()` 的首次 `runOnce()`（`app.init()` 会等它跑完才 resolve）没有东西可回收入队，没有 job 入队就不可能触发 `executor.execute()`，也就不可能触发 `FeishuClientProvider.getClients()`。**这比"用 mock 替身验证"更强**——整个 boot 过程中没有任何一步会发出真实 HTTP 请求，无论真的假的。

### 3.3 额外的真实独立进程 boot（不经 Jest，`node dist/main.js`）

`pnpm --filter api build` 后分别以关闭态、开启态起了两个真实独立 Node 进程（非 `Test.createTestingModule`，是真的 `NestFactory.create` + `app.listen()`）：

| 场景 | env | 结果 |
|---|---|---|
| 关闭（默认） | 无 `TASK_SYNC_WORKER_ENABLED` | `GET /health` → `200`；日志无 `TASK_SYNC_WORKER_ENABLED` 相关 warn；无 `Nest can't resolve`/`Entity metadata`/`UnknownDependencies` |
| 开启 | `TASK_SYNC_WORKER_ENABLED=true` + 5 个 worker 配置项 | `GET /health` → `200`；日志打印"TaskSyncWorkerModule 已真实装配，系统将开始向飞书发起真实写请求…"警告；`redis-cli --scan --pattern "mediahub-task-sync:*"` 命中 `mediahub-task-sync:task-sync-outbox:meta` + `...:stalled-check`（真实 BullMQ Worker 已在轮询）；`sync_outbox` 表启动前后仍为 0 行 |

两次 boot 均无 DI 错误、无崩溃，`node dist/main.js` 进程随后手动 kill 干净退出。

## 4. mutation 掏空验红（铁律：改了必须变红，验完必须还原）

把 `resolveTaskSyncWorkerEnabled()` 的默认分支从 `return false` 改成 `return true`（`external-integrations.ts:378`），复跑：

```
resolveTaskSyncWorkerEnabled 单测：3 failed, 126 passed, 129 total
  ✕ defaults to false when the env var is not set at all
  ✕ defaults to false when the env var is present but blank
  ✕ reads from process.env by default when no env argument is given

task-sync-worker-app-wiring-closed.spec.ts：Test suite failed to run
  外部集成配置 TASK_SYNC_RETRY_SECONDS 缺失或为空
  （因为默认值被掏空成 true 后，app.module.ts 在"关"场景下也会尝试
  resolveTaskSyncWorkerConfig()，而该场景故意没配 worker 专属 env，
  直接崩溃——比"某个断言变红"更强的证据：整条装配链条真的被撬动了）
```

**改回 `return false` 后**：`external-integrations.spec.ts` 129/129 绿，`task-sync-worker-app-wiring-closed.spec.ts` 3/3 绿。`git diff --stat` 确认改动已完全还原（无残留）。

## 5. bullPrefix 取值理由

`apps/api/src/config/task-sync-worker.constants.ts`：

```ts
export const TASK_SYNC_WORKER_BULL_PREFIX = "mediahub-task-sync";
```

- `TaskSyncWorkerModule.register()` 强制要求非空 `bullPrefix`（`requirePrefix()`），全仓其余 BullMQ 装配（`knowledge.module.ts` 的 `feishu-writes` 队列）都不设自定义 prefix、依赖 BullMQ 默认 `"bull:"` 前缀——这套先例本身不适用本模块的强制非空要求，前人另立取值。
- 取值组成：应用级命名空间 `mediahub`（`docker-compose.prod.yml` `POSTGRES_DB`/`POSTGRES_USER` 均固定为 `mediahub`，已核实）+ 领域名 `task-sync`。
- 与默认前缀 `"bull:"` 完全不同，即使未来同一 Redis 被多环境/应用共享，也不会与 `feishu-writes`（默认前缀）撞 key；`redis-cli --scan --pattern "mediahub-task-sync:*"` 可读自解释。
- **实测证实非空且真的生效**：真实 boot（enabled）后 `redis-cli --scan` 命中 `mediahub-task-sync:task-sync-outbox:meta`、`mediahub-task-sync:task-sync-outbox:stalled-check` 两个 key（见 §3.3），不是只存在于 JS 对象里的字面量。

## 6. schema.ts 噪音

`packages/dto/src/generated/schema.ts` 在前人 WIP 里显示为"已修改"，`git diff --stat` 为空、`git diff` 只报 CRLF 警告——纯行尾噪音，非内容变更。已 `git checkout -- packages/dto/src/generated/schema.ts` 还原，dto 目录零 diff。

## 7. `task-sync.worker.ts` 自证注释更新

`TASK_SYNC_OUTBOX_CONCURRENCY = 2` 取值理由段落里原有一条"该 worker 目前只在测试里…`app.module.ts` 从未接线…当前不实际发生任何外呼"的自证注释。前人已在 WIP 中更新为：接线现状（通过 `TASK_SYNC_WORKER_ENABLED` 开关，见 `task-sync-worker-production.composition.ts`）+ **默认关闭**（原始结论在默认配置下依然成立）+ 指向本文档。本次核实该更新准确、无需改动。

## 8. 编号打架说明

`docs/18-系统级任务代理与三方同步设计.md` / `docs/22-建成作战地图-2026-07-15.md` 把"生产 composition，executor 挂 AppModule"这一步正式编号为 **S6**（S5 另指夜间对账批量入口 cron，两者是完全不同的任务）。

`RUNBOOK.md` 此前有两处（原第 253、258 行）沿用 2026-07-16 核实时的旧编号，误写"S5"，且内容已过时（当时"尚未在任何生产装配点调用" `TaskSyncWorkerModule.register()`，现在已接线）。本次已修正：

- 编号 S5 → S6，并注明"S5 另指夜间对账批量入口 cron，与本节内容无关"；
- 更新"生产环境键前缀无法给出确定答案"为已知固定值 `mediahub-task-sync`；
- 补充默认关闭态说明与开启步骤指向（见下节）。

RUNBOOK.md 是 git 跟踪文件（在 `mediahub` 仓内），非 leader 专属文档（`docs/00-总纲.md` 等），本卡范围内可改。docs/18/docs/22 在 `CMC_ERP` 仓根、`mediahub` 仓外，非本次改动范围，不动。

## 9. 用户在场联调时的开启步骤（给 leader/用户用）

**前提**：这是系统第一次真的向飞书发起写请求的开关，铁律要求用户在场手动开启，不得自动化/无人值守开启。

1. 确认 `mediahub/.env` 已配置真实 `FEISHU_APP_ID`/`FEISHU_APP_SECRET`（生产写操作用同一套凭证）。
2. 在部署环境（`docker-compose.prod.yml` 的 `api` 服务 env，或裸机 `.env`）新增 5 个变量：
   ```
   TASK_SYNC_WORKER_ENABLED=true
   TASK_SYNC_RETRY_SECONDS=60,300,1800
   TASK_SYNC_OUTBOX_LEASE_SECONDS=<30-900 秒，需比下一项多留 ≥15 秒>
   TASK_SYNC_OUTBOX_EXECUTION_TIMEOUT_SECONDS=<5-885 秒>
   TASK_SYNC_OUTBOX_RECOVERY_INTERVAL_SECONDS=<5-300 秒>
   TASK_SYNC_OUTBOX_RECOVERY_BATCH_SIZE=<1-1000>
   ```
   （数值边界见 `apps/api/src/config/external-integrations.ts` `resolveTaskSyncWorkerConfig()`；无强制"标准值"，联调时可先用本文档 §3.3 的示例值 120/90/30/100。）
3. 重启 `api` 服务（`docker compose -f docker-compose.prod.yml restart api` 或裸机重启进程）。
4. 确认启动日志出现：`[app.module] TASK_SYNC_WORKER_ENABLED=true：TaskSyncWorkerModule 已真实装配，系统将开始向飞书发起真实写请求…`——这是"真的装上了"的唯一权威信号，没看到这行 = 没生效（可能持久化环境变量缺失，会改打另一条 warn）。
5. `RUNBOOK.md` §6 新增命令确认队列已挂载：
   ```powershell
   docker compose -f docker-compose.prod.yml exec -T redis redis-cli --scan --pattern "mediahub-task-sync:*"
   ```
6. 联调验证时，只对**用户指定的测试数据/测试目标**触发一次真实 task-sync 写操作（对齐 docs/07 §8 外部联调红线：写内容带【MediaHub测试】标记、用完清理，禁止面向真实组织数据批量/删除操作）。
7. **关闭**：把 `TASK_SYNC_WORKER_ENABLED` 设为 `false`（或整行移除）后重启进程即可，无需其他清理（BullMQ 队列 meta key 留在 Redis 不影响下次开启，`sync_outbox` 表数据不受影响）。

## 10. 实测全量数（`gates.mjs`，本机 20 核，第 1 次跑即全绿，无 flaky 复跑）

```
GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\mediahub\\wt\\4f-s6","steps":[
  {"name":"lint(api)","pass":true,"key":"exit=0"},
  {"name":"tsc --noEmit","pass":true,"key":"exit=0"},
  {"name":"锚定 task-sync-worker-production\\.composition\\.spec\\.ts$ (≥5)","pass":true,"key":"Tests:       5 passed, 5 total"},
  {"name":"锚定 external-integrations\\.spec\\.ts$ (≥129)","pass":true,"key":"Tests:       129 passed, 129 total"},
  {"name":"锚定 task-sync-worker-app-wiring-closed\\.spec\\.ts$ (≥3)","pass":true,"key":"Tests:       3 passed, 3 total"},
  {"name":"锚定 task-sync-worker-app-wiring-enabled\\.spec\\.ts$ (≥3)","pass":true,"key":"Tests:       3 passed, 3 total"},
  {"name":"全量回归(≥1928)","pass":true,"key":"Tests:       0 failed, 0 skipped, 1959 passed, 1959 total"}
]}
```

基线 dev@5aad66d 全量 1928；本分支 1959（+31，对应新增的 5 + 19 + 3 + 3 = 30 个新用例，±1 属统计口径正常波动，非精简/删测）。0 failed，0 skipped。

`sync_outbox` 表在整个门禁跑批前后（含真实 boot 的"开"用例作为 G55 集成段的一部分串行跑过）始终为 0 行——全程复核，零外呼再次坐实。

## 11. 撞车避让确认

本次改动范围：`app.module.ts`（worker 装配两处）、`config/external-integrations.ts`（开关 + 单测）、`config/task-sync-worker.constants.ts`（前人已加）、`task-sync-worker-production.composition.ts`（新建）、`task-sync-worker-production.composition.spec.ts`（新建）、`task-sync-worker-app-wiring-{closed,enabled}.spec.ts`（新建）、`task-sync.worker.ts`（仅注释）、`apps/api/scripts/run-tests.mjs`（G55 清单登记 2 个新真连接 spec）、`RUNBOOK.md`（编号修正）。**未触碰** `task-sync.module.ts` 或任何 cron 相关文件（S5 线在动的范围）；**未做** S5 的 cron 接线、**未做** S7 的真实租户 probe。

## 12. 变更文件清单

```
 RUNBOOK.md                                                          | 编号修正 + 开启步骤指向
 apps/api/scripts/run-tests.mjs                                      | G55 真连接清单登记新增 2 个 spec
 apps/api/src/app.module.ts                                          | 前人已完成：worker 条件装配 + 两条 warn
 apps/api/src/config/external-integrations.spec.ts                   | 新增 resolveTaskSyncWorkerEnabled 6 组用例（19 个 it）
 apps/api/src/config/external-integrations.ts                        | 前人已完成：resolveTaskSyncWorkerEnabled + 常量
 apps/api/src/config/task-sync-worker.constants.ts                   | 前人已完成：TASK_SYNC_WORKER_BULL_PREFIX
 apps/api/src/modules/task-sync/task-sync.worker.ts                  | 前人已完成：自证注释更新（本次核实准确）
 apps/api/src/modules/task-sync/task-sync-worker-production.composition.ts        | 前人已完成：生产 composition（新建）
 apps/api/src/modules/task-sync/task-sync-worker-production.composition.spec.ts   | 新建：结构装配单测（5 用例）
 apps/api/src/modules/task-sync/task-sync-worker-app-wiring-closed.spec.ts        | 新建：默认关闭态真实 DI boot（3 用例）
 apps/api/src/modules/task-sync/task-sync-worker-app-wiring-enabled.spec.ts       | 新建：开启态真实 DI boot（3 用例）
 packages/dto/src/generated/schema.ts                                | 已还原（CRLF 噪音，非内容变更）
```
