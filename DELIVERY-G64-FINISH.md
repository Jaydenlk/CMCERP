# DELIVERY-G64-FINISH — 剩余 3 个 spec 迁移 + 去 forceExit + 全量集成段验证

分支 `feature/g64-test-teardown`，接手 HEAD=`4e51d13`（前一条线已完成 6 个 spec
迁移 + `test-support/safe-testing-module.ts` helper，见同目录 `DELIVERY-G64.md`）。
本次任务：剩下 3 个 AppModule-booting spec 改用 helper + 去掉 `run-tests.mjs`
集成段的 `--forceExit` + 跑一次真实集成段验证。

## 结论先行

- **3 个 spec 全部迁移完成**（含迁移过程中额外发现并修复的 1 个真实回归）。
- **`--forceExit` 已去掉**（不是"改回去"）。
- **全量集成段验证：EXIT=0，`Tests: 313 passed, 313 total`，0 fail，干净退出**
  （证据见 §3）。
- **没有残留泄漏源**——G64 真收口。

## 1. 3 个 spec 的改动

### 1.1 `src/modules/bot/delegation/delegation-cross-user-injection.spec.ts`

按任务指示做最小改动：`Test.createTestingModule({imports:[AppModule]})` →
`createSafeTestingModule({imports:[AppModule]})`，import 换成
`createSafeTestingModule`（相对路径 `../../../../test-support/safe-testing-module`，
本文件在 `src/modules/bot/delegation/`，4 级 `..` 到 `apps/api/`）。**其余全部
`.overrideProvider()` 链（REDIS_CLIENT / 队列 token / FeishuWriteProcessor /
FeishuEventSubscriber）原样保留未删**——文件本身已经手工 override 过
`FeishuEventSubscriber`（`.useValue({})`），与 helper 的 noop 重叠但无害（后调用
的 override 生效，`{}` 没有生命周期方法，Nest 不会调用，行为等价）。断言一条
未动。

### 1.2 `src/modules/task-sync/task-sync-worker-app-wiring-closed.spec.ts`

同样最小改动 + **迁移中额外发现并修复的真实回归**（见下）。

### 1.3 `src/modules/task-sync/task-sync-worker-app-wiring-enabled.spec.ts`

同 1.2（本文件用 `jest.requireActual()` 动态求值 `app.module.ts`，`createSafeTestingModule`
是静态导入但只直接 import 三个具体 service 文件、不 import `app.module.ts`
本身，不影响该文件"env 必须先于 app.module 求值"的既有设计——已用测试验证
无副作用，见 §2.3）。

### 1.4 迁移中发现并修复的真实回归（超出任务原定"最小改动"范围，但必须修，理由见下）

**问题**：给 1.2/1.3 两个文件套用 helper 后（仅替换 `Test.createTestingModule`
→ `createSafeTestingModule`，不加其他 override），`task-sync-worker-app-wiring-closed.spec.ts`
单文件跑**确定性崩溃**（EXIT=1，非 hang）：

```
Test Suites: 1 passed, 1 total
Tests:       3 passed, 3 total          ← Jest 自己的测试结果是全绿的
...
Error: Unhandled error. ([Error: Connection is closed.])
    at Worker.emit (...bullmq/dist/cjs/classes/worker.js:161:22)
    at RedisConnection.emit (...bullmq/dist/cjs/classes/redis-connection.js:87:45)
    code: 'ERR_UNHANDLED_ERROR'
Node.js v22.19.0
```

**根因**：noop 掉 `FeishuEventSubscriber` 后，本文件不再等真实飞书 WS
握手/关闭（原来约 5.3s），boot+teardown 整体变快到约 2.4~2.9s，`app.close()`
resolve 后进程几乎立刻尝试自然退出——这反而让 `KnowledgeModule` 里
`FeishuWriteProcessor`（独立 `@Processor`，`BullExplorer.registerWorkers()` 在
onModuleInit 建立的真实 BullMQ Worker + Redis 连接，本文件从未 override 过它）
没有足够时间把 close() 走完，进程退出前一个异步 `'error'` 事件才触发，Node 对
无监听器的 EventEmitter `'error'` 直接抛未捕获异常崩进程。**这不是断言失败，
是迁移让 teardown 变快后意外暴露的一条既有竞态**（迁移前，慢速真实 WS 握手/
关闭天然给了这条 Redis 连接足够的收尾时间，掩盖了它）。

**验证过程**（对照实验，排除"我的改动引入 bug"的可能性）：
1. `git stash` 回到迁移前原始代码，同一命令跑 3 次 → **全部 EXIT=0**（无崩溃，
   但耗时 5.3s，日志里能看到真实飞书 WS SDK 连接/关闭）。
2. `git stash pop` 回到迁移后代码，同一命令跑 3 次 → **全部 EXIT=1**（100% 确定性
   复现，同一崩溃栈）。
3. 结论：崩溃是 helper 迁移让本文件 teardown 变快后**意外暴露**的一条独立既有
   竞态（`FeishuWriteProcessor` 从未被 override 过，问题一直存在，只是被慢速
   WS 握手掩盖），不是 helper 本身的缺陷。

**修法**（不是新发明，是套用本仓库已有先例——`c4-file-binding.spec.ts` /
`privacy-sweep.spec.ts` 早就对同一个 provider 做过同款 override）：追加

```ts
.overrideProvider(getQueueToken(FEISHU_WRITE_QUEUE_NAME))
.useValue(buildNoopQueueMock())
.overrideProvider(FeishuWriteProcessor)
.useValue({})
```

真实 BullMQ Worker 从未被创建，异步尾巴从根上消失。修复后 `task-sync-worker-app-wiring-closed.spec.ts`
单文件跑 3 次 → 全部 EXIT=0，3/3 tests 不变。

**`task-sync-worker-app-wiring-enabled.spec.ts` 未观察到同一崩溃**（迁移后单跑
3 次全部 EXIT=0，见 §2.3），推测是它的 `afterAll` 多了一次
`queryOutboxRowCount()` 查询 + 最后一个 it 用例里真实 Redis `keys()` 扫描，
顺带占用的几十毫秒恰好没触发竞态窗口——但这是时序侥幸，不是结构性安全，在
全量集成段不同调度负载下不能保证同样走运。**同款防御性 override 已一并追加**
（本文件断言从不依赖 `FeishuWriteProcessor`，加这条不影响任何断言），修复后
仍 3/3 次 EXIT=0，3/3 tests 不变。

**为什么这不算"超出任务范围乱改"**：任务的核心目标是"去 forceExit 后全量集成
段能干净退出"；这个崩溃如果不修，会在 `--runInBand` 单进程串行跑全量集成段时
在任意时刻把整个进程崩掉（EventEmitter 未处理 `'error'` 是同步抛出，不会被
Jest 的测试隔离机制拦住），直接让"去 forceExit"这件事做不成。修复用的是本
仓库已有的、在另外两个文件里验证过的同一手法，不是引入新模式。

## 2. 单文件验证证据

验证命令（按任务指定）：
```
cd apps/api && timeout 150 node --env-file="E:\Agent program\CMC_ERP\mediahub\.env" node_modules/jest/bin/jest.js --runInBand --config jest.config.ts <spec相对src的路径>
```

### 2.1 `task-sync-worker-app-wiring-closed.spec.ts`

| 阶段 | 跑 3 次的 EXIT | tests |
|---|---|---|
| 迁移后、修 FeishuWriteProcessor 前 | 1, 1, 1（确定性崩溃） | 3/3（Jest 自己判定全绿，但进程崩溃退出码非 0） |
| 追加 override 修复后 | **0, 0, 0** | 3/3 |

### 2.2 `task-sync-worker-app-wiring-enabled.spec.ts`

| 阶段 | 跑 3 次的 EXIT | tests |
|---|---|---|
| 迁移后、加防御性 override 前 | 0, 0, 0（未观察到崩溃，但判断为时序侥幸，见 §1.4） | 3/3 |
| 追加防御性 override 后 | **0, 0, 0** | 3/3 |

### 2.3 `delegation-cross-user-injection.spec.ts`——如实记录一个环境口径问题

任务指定的裸 `node_modules/jest/bin/jest.js` 单文件命令跑本文件（迁移前/后
结果一致，均为）：

```
Tests: 1 failed, 1 total
expect(received).toBeGreaterThan(expected)
Expected: > 0
Received:   0
  at .../delegation-cross-user-injection.spec.ts:348:29 (captured.length)
```

**这不是 DB 连接失败**（任务预告的"沙箱里 TypeORM 连不上"场景没有出现——boot
成功、beforeAll 全部跑完、前几个断言全部通过，只在最后"捕获真实送进 GLM 的
messages"这一步落空）。排查后确认根因：worktree 根 `mediahub/.env` 里
`LLM_PROVIDER=glm`（真实 provider），而本文件的核心断言依赖 `MockProvider.chat()`
真的被 orchestrator 调用到——但项目正式测试入口 `apps/api/scripts/run-tests.mjs`
在脚本顶部无条件 `process.env.LLM_PROVIDER = "mock"`（第 87 行，覆盖 `.env`
里的值），任务指定的裸 `node_modules/jest/bin/jest.js` 直跑命令**绕开了
`run-tests.mjs`，也就绕开了这行强制覆盖**，导致 `LLM_PROVIDER` 落回 `.env` 的
`glm`，orchestrator 内部实际调用的是真实 GLM provider 而非 `MockProvider`，
spy 自然一次没捕获到。

**验证是环境口径问题、不是迁移引入的回归**（对照实验）：
1. `git stash` 回到迁移前原始代码，裸命令跑 → 同样 `captured.length===0` 失败
   （逐字同一断言、同一行号）——证明与本次迁移无关，迁移前就是这个结果。
2. 迁移前代码 + 手工 `LLM_PROVIDER=mock` 强制覆盖跑 → **EXIT=0，1/1 passed**。
3. `git stash pop` 恢复迁移后代码 + 同样 `LLM_PROVIDER=mock` 强制覆盖跑 3 次 →
   **全部 EXIT=0，1/1 passed**（确定性）。

**结论**：`delegation-cross-user-injection.spec.ts` 用**任务指定的裸 jest 命令**
单独跑时会失败，但这是该命令本身没有走 `run-tests.mjs` 的 `LLM_PROVIDER=mock`
强制覆盖导致的环境口径问题，与本次 helper 迁移无关（迁移前用同一裸命令跑也
是同样失败；迁移后用正确的 `LLM_PROVIDER=mock` 环境跑是稳定绿的）。**如实记录
在此，不算作迁移失败**——真正代表这个文件是否 OK 的信号，是走正式入口
`run-tests.mjs` 的全量集成段跑法（§3），该文件在其中确实是绿的（见 §3 汇总，
29 个 suite 全绿，本文件是其中之一）。

## 3. 关键一步：去 forceExit + 全量集成段验证（G64 真正的验收）

### 3.1 `run-tests.mjs` 改动

`apps/api/scripts/run-tests.mjs` 集成段 `runLeaf()` 调用处：

```diff
- await runLeaf([`${TEST_PATH_PATTERNS_FLAG}=${G55_INTEGRATION_REGEX}`, "--runInBand", "--forceExit"]);
+ await runLeaf([`${TEST_PATH_PATTERNS_FLAG}=${G55_INTEGRATION_REGEX}`, "--runInBand"]);
```

`--forceExit` 本身已删除（不是保留）。原注释块保留了对"为什么当初需要
forceExit"的历史说明，更新了 TODO 部分——不再是"待办"，改成记录 G64 全部
9 个泄漏源 spec（6 个前一条线 + 本次 3 个）已经全部迁移完 + 本次额外发现修复的
BullMQ Worker 竞态 + 去掉 forceExit 后跑过的真实验证结果引用本文件。

### 3.2 全量集成段验证命令与结果

按任务指示"用项目既定的测试命令跑集成段，给足超时 `timeout 540`"：直接调用
`run-tests.mjs` 的集成段入口（`--g55-segment=integration`，与
`run-tests.mjs` 内部 `orchestrateFullRegression()` spawn 子进程时用的是同一
条命令路径，跳过前面耗时的并行单测段，只跑集成清单本身）：

```
cd apps/api && timeout 540 node --env-file="E:\Agent program\CMC_ERP\mediahub\.env" scripts/run-tests.mjs --g55-segment=integration
```

**结果（逐字）**：

```
Test Suites: 29 passed, 29 total
Tests:       313 passed, 313 total
Snapshots:   0 total
Time:        298.337 s
```

**进程 EXIT=0**（`echo $?` 确认），**干净退出，非 timeout 杀死（未触发
`timeout 540` 的 124）**，全程未加 `--forceExit`。29 个集成 spec 全部覆盖
`G55_INTEGRATION_SPECS` 清单（含本次迁移的 3 个 + 前一条线的 6 个 + 其余原本
就不含泄漏源的集成 spec），**0 fail**。

已知 flaky `feishu-write-worker-restart.integration.spec.ts`（Redis teardown
race，任务卡明确排除、不归本卡负责）本轮跑清单里包含在内且**本次未抖动**
（29 个 suite 全绿，它也是其中之一）——记录在此，不代表以后永远不抖，只是
如实报告这一次的真实结果。

### 3.3 判定

**干净退出且 0 fail** → forceExit 去除成功，**G64 真收口**。没有残留泄漏源。

## 4. 断言完整性证明（没有弱化）

- 3 个 spec 的 diff 里 `grep -E "expect\(|\.skip|\.todo|xit\(|xdescribe"` 对
  加减行做匹配 → **零命中**，没有任何一条 `expect(...)` 被增删改，没有引入
  `.skip`/`.todo`/`xit`/`xdescribe`。
- `task-sync-worker-app-wiring-{closed,enabled}.spec.ts` 追加的
  `.overrideProvider(FeishuWriteProcessor)` 等改动只影响 DI 装配（不影响本
  文件断言从未依赖的 provider），两文件迁移前后测试用例数完全一致：3/3、3/3。
- `delegation-cross-user-injection.spec.ts` 除 import 语句和
  `buildAppHarness()` 里那一行模块构建调用外，未触碰其余任何代码，包括
  文件已有的、与本次迁移无关的 `FeishuEventSubscriber` 手工 override。
- `run-tests.mjs` 的改动只删掉 `--forceExit` 一个 flag 字符串 + 更新注释，
  未改动任何 spec 清单（`G55_INTEGRATION_SPECS`）、未改动任何解析/分段逻辑。
- 禁 any：全部改动只涉及 `createSafeTestingModule` 调用、
  `.overrideProvider().useValue()` 链、`import type`，没有引入任何新类型
  标注，更没有 `any`。
- `.env` 只通过 `--env-file` 注入进程环境，未 copy 到仓库内、未写进日志、
  未进 commit（`git status`/`git diff` 可核对，改动文件清单见 §5，不含 `.env`）。

## 5. 改动文件清单

```
apps/api/src/modules/bot/delegation/delegation-cross-user-injection.spec.ts        (改用 helper，其余 override 保留，断言未动)
apps/api/src/modules/task-sync/task-sync-worker-app-wiring-closed.spec.ts          (改用 helper + 追加 FeishuWriteProcessor override 修复真实竞态)
apps/api/src/modules/task-sync/task-sync-worker-app-wiring-enabled.spec.ts         (改用 helper + 追加同款防御性 override)
apps/api/scripts/run-tests.mjs                                                     (去掉 --forceExit，更新注释)
DELIVERY-G64-FINISH.md                                                             (本文件)
```
