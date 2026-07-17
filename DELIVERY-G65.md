# DELIVERY-G65 —— 生产优雅关闭挂起真bug修复

分支 `fix/g65-recovery-shutdown-timeout`，off `dev=3338d92`。

## ① 现状确认（改动前）

两个 recovery service 结构一致（`announcement-delivery-recovery.service.ts` 注释里明确写了"结构对齐参照实现 `NotificationRequiredDeliveryRecoveryService`"）：

- `private active: Promise<void> | undefined;` —— 追踪"当前在飞 tick"的
  Promise。
- `runOnce()`：若 `this.active` 已存在直接复用（去重并发调用）；否则
  `this.recoverAndExecute()` / `this.tick()`（真正的 recovery 业务逻辑：
  查库、捞过期租约、批量执行投递）包一层 `.finally(() => { if
  (this.active === tracked) this.active = undefined; })` 赋给
  `this.active` 并返回。
- `onApplicationShutdown()`（改动前）：

  ```ts
  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    if (this.interval !== undefined) clearInterval(this.interval);
    await this.active;
  }
  ```

  `await this.active` 裸等——如果当前正好有一次 tick 在飞且它的 Promise
  因为 DB 慢/外部依赖（飞书/Resend HTTP）挂住而**永不 resolve/reject**，
  `onApplicationShutdown()` 就永久挂起不返回。NestJS `app.close()` 会等
  所有 `onApplicationShutdown` 钩子完成，所以生产 redeploy 时一旦撞上这
  个窗口，部署进程卡死，需要人工强杀。

- 全仓核实"无超时兜底"属实：
  - `notification-required-delivery.executor.ts:80-109`
    的 `dispatchWithTimeout()` 用 `AbortController` + `Promise.race`
    给**单条**投递的 HTTP 调用兜了超时，但那是 executor 层，不覆盖
    `recoverAndExecute()` 里 `store.recoverExpiredLeases()` /
    `store.listDue()` 这两次 DB 查询本身——如果 DB 连接池耗尽/查询挂住，
    没有任何超时会让它们 reject。
  - `announcement-delivery-recovery.service.ts` 的 `tick()` 里
    `ensureAttemptsForNewRecipients()` 第一条语句就是裸
    `this.dataSource.query(...)`，同样没有 statement_timeout /
    Promise.race 包裹。
  - 全仓 grep `statement_timeout|query_timeout|lock_timeout` 在
    `notification` 模块下零命中。
  - 结论：`this.active` 追踪的 tick **整体**没有任何超时上限，`await
    this.active` 的挂起风险属实、无兜底。

## ② 改法

只改 `onApplicationShutdown()` 的等待方式，`recoverAndExecute()` /
`tick()` 内部的 recovery 业务逻辑（查库/捞租约/批量投递）逐字未动。

```ts
async onApplicationShutdown(): Promise<void> {
  this.stopping = true;
  if (this.interval !== undefined) clearInterval(this.interval);
  const active = this.active;
  if (active === undefined) return;

  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve();
    }, SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS);
  });
  try {
    await Promise.race([active, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (timedOut) {
    this.logger.warn(
      `... tick did not finish within ${SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS}ms shutdown window; proceeding with shutdown`,
    );
  }
}
```

**超时值：`SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS = 5_000`（两个服务一致），理由**：

- 稳态下单次 tick（批量受 `recoveryBatchSize * MAX_EXECUTION_BATCHES_PER_TICK`
  / `MAX_DELIVERIES_PER_TICK` 硬顶、执行走 `Promise.allSettled`/受限并发
  分页）通常远小于 1s 完成，5s 留出充分余量。
- 万一 DB/外部依赖真挂住，5s 后放行 shutdown 继续返回，不让部署进程无限
  期卡死——5s 相对于典型部署优雅关闭窗口（数十秒量级）是很小的一截，不
  会让部署"卡太久"。
- **提前放行不会丢单**：两个服务的正确性本就建立在"进程可能被直接
  SIGKILL（零优雅关闭窗口）"之上——`recoverExpiredLeases()` 就是干这个
  的：租约到期后下一次进程/tick 会重新捞回未完成的条目。超时放行只是把
  "卡住的尾巴"从"这次优雅关闭内等到底"改成"延后到下次 recovery
  处理"，语义上和硬杀进程时的既有容错路径一致，不是新引入的风险。

**Promise.race 的 loser 不会造成 unhandledRejection**：`Promise.race`
在内部会对数组里的每个 promise 都挂 `.then(resolve, reject)`，即使
`timeout` 先赢，`active` 之后若才 reject 也已经被"消费"过，不会冒出
Node 的 unhandledRejection 警告——这是本仓库既有同款模式
（`notification-delivery.service.ts:455-466` 的 `withTimeout()`）已经在
用的写法，此处对齐复用，没有新发明。

**tick 本身可取消**：没加。任务口径是"不确定就只做超时兜底，别过度设计"
——`AbortController` 贯穿 `recoverExpiredLeases`/`listDue` 这类 TypeORM
查询需要改 store 层签名，风险/改动面明显超出"修关闭挂起"这张卡的范围，
且超时兜底已经完全解决"永久挂起"这个核心bug，故不加。

## ③ mutation 双向证据

新增两个 co-located 单测文件（不启 AppModule，纯桩件驱动，不需要真数据库）：

- `apps/api/src/modules/notification/notification-required-delivery-recovery.service.spec.ts`
- `apps/api/src/modules/notification/announcement-delivery/announcement-delivery-recovery.service.spec.ts`

每个文件 3 条用例，mutation 关键的是第 3 条
"resolves within the shutdown timeout window and logs a WARN when the
active tick never resolves"：用桩件让 store/dataSource 的查询方法返回
`new Promise<never>(() => undefined)`（永不 resolve，模拟 DB/外部依赖真
卡住），`jest.useFakeTimers()` + `jest.advanceTimersByTimeAsync(SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS)`
把虚拟时钟推过超时窗口，断言 `onApplicationShutdown()` 在此窗口内 resolve
且 `Logger.prototype.warn` 被调用、消息里带超时值。另配了一个用真实
`setTimeout`（在 `jest.useFakeTimers()` 生效前就存好引用，不受 fake
timers 影响）实现的 `withRealWatchdog()`，给断言兜一个 2-3s 的真实墙钟
上限——保证即使 mutation 复现（bug 还在）时测试也不会真的把测试进程挂死，
而是在有限真实时间内以失败断言收场。

**双向验证过程（已实际执行，非描述）**：

1. **改回裸 `await this.active`**（去掉两个服务里的 `Promise.race` 超时
   保护，spec 文件不动）→ 单独跑两个 spec：

   ```
   FAIL src/modules/notification/notification-required-delivery-recovery.service.spec.ts
     ● ... resolves within the shutdown timeout window and logs a WARN when the active tick never resolves
       expect(received).toBe(expected)
       Expected: "RESOLVED"
       Received: "WATCHDOG_TIMEOUT"
   Tests: 1 failed, 2 passed, 3 total

   FAIL src/modules/notification/announcement-delivery/announcement-delivery-recovery.service.spec.ts
     ● ... resolves within the shutdown timeout window and logs a WARN when the active tick never resolves
       Expected: "RESOLVED"
       Received: "WATCHDOG_TIMEOUT"
   Tests: 1 failed, 2 passed, 3 total
   ```

   两个服务的 mutation-critical 用例都**红**（其余两条非超时相关用例仍绿，
   符合预期：它们不依赖超时机制）——证明测试真的拦住了"在飞 tick 永不
   resolve 导致 shutdown 永久挂起"这个真bug，不是空测试。

2. **改回修复版**（原样恢复 `Promise.race` 超时保护）→ 重跑：

   ```
   Test Suites: 2 passed, 2 total
   Tests:       6 passed, 6 total
   Time:        0.684 s
   ```

   6/6 **绿**，真实 jest 进程退出码 0（用独立文件捕获，未被管道掩盖）。

## ④ 单文件 spec 退出码 + tsc

```
cd apps/api && node --env-file="E:\Agent program\CMC_ERP\mediahub\.env" \
  node_modules/jest/bin/jest.js --runInBand --config jest.config.ts \
  src/modules/notification/notification-required-delivery-recovery.service.spec.ts \
  src/modules/notification/announcement-delivery/announcement-delivery-recovery.service.spec.ts
```

- 退出码：**0**（重定向到文件单独确认，未被 `| tail` 管道掩盖）。
- `Test Suites: 2 passed, 2 total` / `Tests: 6 passed, 6 total`。
- 无 open-handle 警告（watchdog 定时器用完即 `clearTimeout`）。

```
cd apps/api && node_modules/.bin/tsc --noEmit -p tsconfig.json
```

- 退出码：**0**，零错误输出。
- 说明：`tsconfig.json` 的 `exclude` 里有 `**/*.spec.ts`，所以这次
  `tsc` 覆盖的是两个改动的**源文件**；两个新 spec 文件的类型正确性由
  `ts-jest`（该项目 jest 预设默认开 diagnostics，非
  `isolatedModules`）在上面的 jest 跑批里已经验证——若类型有误
  `ts-jest` 会在编译期直接报错并让用例失败，而不是我们看到的 6/6 绿。
- `eslint` 额外跑了这 4 个改动/新增文件（非全量门禁），零告警零错误。

## ⑤ 未改业务逻辑确认

`git diff --stat`：

```
 announcement-delivery-recovery.service.ts | 33 +++++++++++++++++-
 notification-required-delivery-recovery.service.ts | 40 +++++++++++++++++++++-
 2 files changed, 71 insertions(+), 2 deletions(-)
```

两个文件的 diff 只涉及：① 新增一段注释 + `export const
SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS = 5_000` 常量声明；②
`onApplicationShutdown()` 方法体替换。`recoverAndExecute()` /
`tick()` / `ensureAttemptsForNewRecipients()` /
`runOnce()` 等所有 recovery 业务逻辑方法**逐字未动**（diff 里没有出现）。

## 纪律自查

- 无 `any`：新增 stub 沿用仓库既有 `as unknown as X` 约定
  （`task-batch-token.store.spec.ts:20` 等已有先例），没有出现 `any`
  关键字。
- 未弱化断言：两个 mutation-critical 用例都用 `toBe("RESOLVED")` 精确
  相等断言（不是宽松的 truthy/not.toThrow），WARN 断言用
  `toHaveBeenCalledWith(expect.stringContaining(...))` 精确核对超时值
  出现在日志里。
- `.env` 只用 `--env-file`，没有改 `.env` 内容、没有把密钥打进代码/日志。
