# DELIVERY-S5-GATING — S5 夜间对账 cron 默认关 gating 返修

## 0. 背景与派工

审计发现 S5 的 03:00 对账 cron（`TaskSyncReconciliationCron`）合入后会**无条件对飞书发真请求**，破坏本项目"零外呼默认关"（联调前不碰真飞书）铁律：S6 的写回 executor 已被 `TASK_SYNC_WORKER_ENABLED` 默认关 gated，S5 的对账 cron（读飞书 + 通知）漏了同类 gating。本卡任务：加默认关 gating + mutation 自证，不改对账业务逻辑。

工作分支：`integration/s5-merge`（cwd `E:\Agent program\CMC_ERP\mediahub\wt\s5-merge`），起点 HEAD `6971c0e`。sol 通道当前 down（上游 Codex EOF），本卡为 sonnet 级验证，sol 审待补。

## 1. 现状复述 + 独立核实

独立读代码核实（非照抄任务卡描述）：

- `apps/api/src/modules/task-sync/task-sync-reconciliation.cron.ts` 的 `handleCron()`（改动前）无条件调用
  `this.batch.runFullReconciliation({ source: "cron" })`，没有任何开关判断。
- `TaskSyncReconciliationBatchService.runFullReconciliation()`
  （`task-sync-reconciliation-batch.service.ts:143`）→ `runLocked()`（advisory lock 内）→
  `sweepActiveBindings()` → `reconcileOneBinding()`（:271-296）→
  `this.taskSyncService.reconcileBinding(...)`（:277，`TaskSyncService.reconcileBinding` 唯一调用点）。
- `TaskSyncService.reconcileBinding()`（`task-sync.service.ts:158`）第一步即
  `this.observations.observe(...)`（:164，`TaskSyncObservationService.observe` 唯一调用点）。
- `TaskSyncObservationService.observe()`（`task-sync-observation.service.ts:230`）真调
  `docx.readDocumentBody(...)`（:259，飞书文档 GET）与
  `bitable.getRecord(...)`（:265，飞书多维表格记录 GET）——两个真实飞书 HTTP 请求，per active binding。
- `runLocked()` 收尾无条件调用 `this.notifyAdmins(summary)`（`task-sync-reconciliation-batch.service.ts:233`，
  批次成功/失败/冲突均执行，非仅失败态），`notifyAdmins()`（:337-351）调用真实
  `NotificationService.notify(...)`（:345，走真飞书卡片投递给主席/系统管理员）。
- 全仓 `grep` 确认 `runFullReconciliation`/`TaskSyncService.reconcileBinding`/
  `TaskSyncObservationService.observe` 三者在生产代码里**都只有唯一调用者**，链路严格单向：
  `handleCron()` → `runFullReconciliation()` → `runLocked()` →
  `sweepActiveBindings()` → `reconcileOneBinding()` → `reconcileBinding()` → `observe()`
  （外加 `runLocked()` 结尾同级的 `notifyAdmins()`）。
- `grep TASK_SYNC_WORKER_ENABLED` 在 S5 改动前的 cron 文件里 0 命中，确认审计描述属实：S5 分支完全没有 gating。

结论：审计描述准确，独立核实通过。

## 2. 开关选择：复用 `TASK_SYNC_WORKER_ENABLED`（未新增独立开关）

依据（读完 S6 现有实现后判断，非拍脑袋）：

1. **该开关默认关闭且刻意未登记进 `.env.example`。** `.env.example` 的 `TASK_SYNC_*` 条目只有
   `TASK_SYNC_TIMEZONE`/`TASK_SYNC_CRON`/`TASK_SYNC_OUTBOX_*` 几项，独缺 `TASK_SYNC_WORKER_ENABLED`
   （`grep TASK_SYNC .env.example` 验证）。这个"默认关、连模板文件都不给"的既定姿态与本卡"默认零飞书外呼"
   的硬要求完全同构——复用即继承这条已验证过的纪律与 `resolveTaskSyncWorkerEnabled()` 严格拒绝式解析
   （非 `"true"`/`"false"` 直接抛错拒绝启动，而非静默当 false），不需要为新开关重新审一遍同样的默认值/
   校验风格。
2. **语义耦合合理。** 对账 cron 发现字段差异后经 `TaskSyncPendingOutboxEnqueueAdapter` 把待写回内容落进
   `sync_outbox` 表（S6 范围之前的临时实现，只落库不建 Redis/BullMQ 连接），真正把 `sync_outbox` 行处理
   并写回飞书的是 `TASK_SYNC_WORKER_ENABLED` 打开的 `TaskSyncWorkerModule`（`task-sync-worker-production.composition.ts`）。
   worker 关闭时对账照常跑，只会不断读飞书、把 outbox 行堆积在没有消费者的队列里，价值有限；把整条
   task-sync 特性收在同一个开关下，符合"未联调前整个特性都不碰真飞书"的系统铁律，也避免运维需要记两个
   默认关闭的开关才能确认"今晚零外呼"。

若未来对账与 worker 需要独立启停（例如只想跑对账报表、不想真写回），届时再拆分为独立
`TASK_SYNC_RECONCILIATION_ENABLED` 不迟；当前没有这个需求，遵循 KISS 不预先拆分。`.env.example` 无需改动
（`TASK_SYNC_WORKER_ENABLED` 本来就刻意缺席，本卡不改变这一点）。

## 3. Gating 加在哪

`apps/api/src/modules/task-sync/task-sync-reconciliation.cron.ts`，`TaskSyncReconciliationCron.handleCron()`
最前面：

```ts
async handleCron(): Promise<void> {
  if (!resolveTaskSyncWorkerEnabled()) {
    this.logger.debug(
      "[task-sync] 03:00 对账 cron 触发但 TASK_SYNC_WORKER_ENABLED 未开启，" +
        "本轮跳过（零飞书外呼：不 observe、不 reconcileBinding、不 notifyAdmins）",
    );
    return;
  }
  const result = await this.batch.runFullReconciliation({ source: "cron" });
  // ...原有逻辑不变...
}
```

选在 cron 入口（而非 `TaskSyncReconciliationBatchService` 内部）的理由：`runFullReconciliation` 只有这一个
调用点（见第 1 节），卡在这里 skip 等价于同时保证 `observe()`/`reconcileBinding()`/`notifyAdmins()` 三者
零调用；且不改动已被此前审计判定 correct 的 advisory lock/防重入/sweep 业务逻辑，改动面最小、风险最低。

**未触碰**：`task-sync-reconciliation-batch.service.ts`（业务逻辑文件）本次改动为 0 行。

## 4. Mutation 自证（双向证据）

新增单元测试 `apps/api/src/modules/task-sync/task-sync-reconciliation.cron.spec.ts`（桩件级，不启真
`AppModule`，不连真 Postgres/真飞书——`TaskSyncReconciliationCron` 用纯构造函数注入一个
`{ runFullReconciliation: jest.fn() }` 桩件替代真实 `TaskSyncReconciliationBatchService`）。

判据说明：由于第 1 节确认的"三者严格唯一调用链"，断言 `runFullReconciliation` 的调用次数
即等价于断言 `observe()`/`reconcileBinding()`/`notifyAdmins()` 的调用次数——OFF 时前者为 0，
后三者必然也是 0（生产代码里没有绕过 `runFullReconciliation` 触达它们的路径）。

7 个用例覆盖：flag 未设置（真实生产默认态）、显式 `"false"`、大小写 `"FALSE"`、`"true"`、大小写
`"TRUE"`、非法值（`resolveTaskSyncWorkerEnabled` fail-closed 抛错，batch 仍未被调）、flag on 但批次报告
`skipped=true`（advisory lock 竞争，既有逻辑不受本次改动影响）。

**Green（gating 生效，改动后）：**

```
Test Suites: 1 passed, 1 total
Tests:       7 passed, 7 total
```

**Red（mutation：临时把 gating 分支删除，还原成无条件调用）：**

```
FAIL src/modules/task-sync/task-sync-reconciliation.cron.spec.ts
  ● ... flag unset (real production default): ...
    TypeError: Cannot read properties of undefined (reading 'skipped')
      at TaskSyncReconciliationCron.handleCron (...:91:16)
  ● ... flag explicitly "false": ...
  ● ... flag "FALSE" (case-insensitive): ...
  ● ... flag set to an invalid value: ...
Test Suites: 1 failed, 1 total
Tests:       4 failed, 3 passed, 7 total
```

四个"OFF 应该零调用"的用例应声变红——`this.batch.runFullReconciliation` 被无条件调用后，桩件默认返回
`undefined`，`result.skipped` 读取抛出 `TypeError`，证明 gating 移除后确实会打进 `runFullReconciliation`
（也就是会真的 observe/reconcileBinding/notifyAdmins）。三个"ON 应该调用"的用例在这次 mutation 下继续通过
（预期内——mutation 只影响 OFF 分支）。改回 gating 后重跑，7/7 恢复绿。此为把关键判断从"读代码相信"
升级为"用可复现命令实证"的双向证据。

复现命令（在 `apps/api` 目录）：

```
LLM_PROVIDER=mock node_modules/.bin/jest --config jest.config.ts \
  src/modules/task-sync/task-sync-reconciliation.cron.spec.ts --no-coverage
```

## 5. 验证

- `tsc -p tsconfig.json --noEmit`：EXIT=0，零类型错误。
- `eslint` 对两个改动/新增文件：EXIT=0，零告警。
- 单元测试（本卡新增，桩件级）：7/7 绿，mutation 双向证据见第 4 节。
- `src/modules/task-sync/` 全目录（11 个 spec 文件，含真 Postgres/Redis 的
  `task-sync-worker-app-wiring-{closed,enabled}.spec.ts` 真实 boot 门禁）：**397/397 绿**，确认 gating
  改动未破坏 S6 既有的"默认关闭=零外呼"boot 门禁与其余既有单测。
- **全量门禁跑了，跑完了**（未用 `run_in_background` 起后不管；前台等待到完整退出码），命令
  `node scripts/run-tests.mjs`（two-phase G55 编排：unit 并行段 + integration 串行段）：

  ```
  · unit (parallel): 0 failed, 1801 passed, 0 skipped, 1801 total
  · integration (serial --runInBand): 5 failed, 349 passed, 0 skipped, 354 total
  Tests:       5 failed, 0 skipped, 2150 passed, 2155 total
  ```

  **5 个失败全部集中在同一个文件 `apps/api/test/task-sync-reconciliation-batch.integration.spec.ts`，
  且已核实与本次改动无关（详见第 6 节"新发现"第一条，含 `git stash` 清空基线复现证据）**——不是回归。
  其余 2150 个测试（含全部单元段、其余 32 个 integration 文件）100% 绿。

  跑门禁过程中的一个操作教训：第一次直接 `source .env` 后跑门禁，会把 `.env` 里的
  `NODE_ENV=development` 带进 Jest 进程，压制 Jest 自身默认注入的 `NODE_ENV=test`，导致依赖
  `NODE_ENV==="test"` 才允许本地飞书模拟器回环地址（`feishuBaseUrl()`）的集成测试改走"非测试环境仅允许
  已验证飞书端点"分支而失败（甚至真的发出过一次到 `open.feishu.cn` 的网络请求，被沙箱环境拒绝/超时）。
  第二次显式 `unset NODE_ENV` 后复跑，此类失败消失，暴露出的是下面登记的另一个真实预存在问题。

## 6. 只登记不修的 nit

**新发现（本卡验证门禁过程中发现，非任务卡原列清单）：**

1. **`apps/api/test/task-sync-reconciliation-batch.integration.spec.ts` 5 个用例确定性失败
   （非 flaky，非本卡引入的回归）。** 用 `git stash push -u` 清空本卡两个改动文件（`cron.ts` 改动 +
   新 `cron.spec.ts`）回到裸 `6971c0e` 基线，单独重跑该文件，**同样 5 个用例、同样报错**——证明与本卡
   gating 改动无关，是该集成测试自身预存在的问题。根因已定位（只读诊断，未修复）：该文件的
   `seed()`/`BASELINE_FIELDS`（:160-166）用英文字段名做飞书 Bitable 记录桩件
   （`"Deadline"`/`"Priority"`/`"Task status"`/`"Assignee"`），但它 `import` 的是真实
   `TaskSyncModule`（`task-sync.module.ts`），该模块内 `TASK_SYNC_BITABLE_FIELD_MAPPING` provider 已在
   某次改动中固定为**生产中文字段名**（`{title:"标题", deliverableDeadline:"截止时间", priority:"优先级",
   status:"任务状态", assigneeMemberId:"负责人"}`，见 `task-sync.module.ts:71-78` 注释提到的"docs/18 §5.2
   锁定字段列表"）。`TaskSyncObservationService.resolveBitableAssignee()`
   （`task-sync-observation.service.ts:355`）用 `record.fields[this.mapping.assigneeMemberId]` 即
   `record.fields["负责人"]` 取值，但桩件记录只有英文键 `"Assignee"`，取到 `undefined`；`undefined`
   既不是 `null` 也不是空数组，落进 `!Array.isArray(value)` 分支直接抛 `invalid_observation`——每个
   seed 出来的 binding 的 `observe()` 都必然失败，`succeededCount`/`conflictedCount` 永远是 0，5 个
   断言全部落空。修法应是把该测试文件的桩件字段名与 `sync_snapshots`/`normalizeTaskSyncFields`
   的读取路径也一并核对后同步改成中文键（或改为显式 `.overrideProvider(TASK_SYNC_BITABLE_FIELD_MAPPING)`
   注入测试专用英文映射）——不在本卡改动范围（不碰对账业务逻辑/不碰这份独立集成测试文件），登记给
   leader 另行派工。复现命令：
   ```
   cd apps/api && node_modules/.bin/jest --config jest.config.ts \
     --testPathPatterns="test/task-sync-reconciliation-batch\.integration\.spec\.ts$" \
     --no-coverage --runInBand
   ```

**任务卡原列清单（逐条登记，均未修改代码）：**

2. **`sync_batches.status` 报表语义 gap。** `TaskSyncReconciliationBatchService.runLocked()` 自行计算
   `status`（succeeded/failed/conflicted，见 `renderSummary()` 前的判定逻辑），但
   `TaskSyncRunFinalizerService.finalizeRun()` 从未被本服务调用——`sync_batches.status` 反映的是"对账扫描
   当下的即时判定"，不是"批次内所有 outbox 写回真正落地后的最终投递结果"。两者在 worker 异步执行的架构
   下天然可能不一致（对账当下成功，写回队列里稍后失败，`sync_batches` 行不会再更新）。登记，不在本卡
   改动范围。
3. **advisory lock 半开 TCP caveat。** `pg_try_advisory_lock` 的持有者是数据库连接本身；若进程硬宕机
   （非优雅关闭）导致 TCP 连接进入半开状态，PostgreSQL 服务端要等到 TCP keepalive 超时才能判定连接已死
   并释放会话级锁——这段时间窗口内后续对账 cron 触发会被误判为"上一批次仍在运行"而跳过。这是标准
   PostgreSQL advisory lock 已知行为（非本卡代码缺陷），建议后续接入外部监控/告警覆盖这段窗口，不在本卡
   改动范围。
4. **突然关闭时 `sync_batches` 行残留 `status='processing'`。** 若进程在 `runLocked()`
   执行期间被强杀（非优雅关闭），当次批次已 `insert` 的 `sync_batches` 行会永久停留在 `status='processing'`，
   没有任何清理/超时机制会把它转成终态。登记，不在本卡改动范围。
5. **`PAGE_SIZE=50` 分页未被 >3 binding 场景测试覆盖。** 现有测试（新增的 cron 桩件测试 + 既有
   `task-sync-reconciliation-batch.integration.spec.ts`，后者当前因第 6.1 条问题整体失败）没有构造过
   跨页（>50 条 active binding）场景验证 `fetchBindingPage()` 的游标分页逻辑（`sweepActiveBindings()`/
   `sweepConflictedBindings()` 均依赖它）。评估后判断：要在桩件级正确模拟 TypeORM
   `Repository.createQueryBuilder()` 链式调用（`.select().where().orderBy().limit().andWhere().getRawMany()`）
   并同时覆盖分页游标推进，工作量与引入新测试自身出错的风险，超出本卡"只加入口 gating"的最小改动范围
   （尤其目前该表业务逻辑的唯一现成集成测试文件本身有第 6.1 条独立问题待修，尚不是可靠的落脚点）。**只登记，
   未添加**，与任务卡"不确定只登记"的许可一致。

## 7. 改动文件清单

- `apps/api/src/modules/task-sync/task-sync-reconciliation.cron.ts`（改动，+43 行，全部为注释 + gating 分支，
  原有 `handleCron()` 逻辑主体逐字保留）
- `apps/api/src/modules/task-sync/task-sync-reconciliation.cron.spec.ts`（新增，7 个用例）
- `DELIVERY-S5-GATING.md`（本文件，新增）

`.env`/`.env.example` 均未改动（第 2 节已说明原因）；`task-sync-reconciliation-batch.service.ts`
（业务逻辑）0 行改动。
