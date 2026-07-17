# DELIVERY-G55 — 全量套件并行争抢 flaky 修复（测试执行编排隔离）

- 卡号：G55（docs\14「公测前修缮总计划」G55 条）
- 分支：`feature/g55-stability`（基线 dev@76f36a8，含 ANN-2 + G48）
- worktree：`E:\Agent program\CMC_ERP\mediahub\wt\g55b`
- 改动范围：**测试执行编排 + 1 处观测竞态加固**（`apps/api/scripts/run-tests.mjs` + `apps/api/test/task-sync-outbox-worker.spec.ts`，详见 §2.5），未碰任何产品代码、未改任何测试断言期望值/超时/真实性。

---

## 0. 现有 WIP 评估（前一 agent 会话中断留下的未提交改动）——沿用 + 修 2 处致命缺陷

前一 agent 留下 `run-tests.mjs` 的两段式编排 WIP。**方向正确，予以沿用（KISS，不推倒重来）**，
但它未能跑通全量回归，实测定位到 2 处必须修复的缺陷，另加 1 处附带修复：

- **缺陷 A（清单漏检 4 个真实连接 spec）**：WIP 首版清单 19 个，仅用「文件里直接出现
  `DATABASE_URL`/`REDIS_URL`/`new DataSource`/`new Redis`」这类**字面量关键字**筛选，
  漏掉了另一类连接姿势——**经 `Test.createTestingModule({imports:[AppModule]})` + `app.init()`
  冷启动整个 AppModule**（AppModule 内部真实装配 TypeORM DataSource + Redis + BullMQ，
  测试文件本身不含字面量关键字）。逐文件读代码核实后补齐 4 个（见 §1 清单标 ★ 的行）。
  清单不完整 = flaky 修不净，故此为必需项。**特别纠正**：WIP 的 DELIVERY 稿曾把
  `c4-file-binding.spec.ts` / `task-sync-command-port.spec.ts` 当作「纯/mock 不连真实资源」而**排除**，
  系只看到 `ioredis-mock` 却未注意到二者仍经真实 `DataSource` 连**共享 PG**（后者 describe 标题即
  "real PostgreSQL transaction"）——本版补入。

- **缺陷 B（致命，WIP 未跑通的直接原因）**：WIP 父编排用
  `spawnSync(..., stdio:["inherit","pipe","inherit"])` **只捕 stdout** 再解析 `Tests:` 行。
  但**实测 Jest reporter 把 `Test Suites:`/`Tests:`/`Time:` 汇总行及失败详情统统写到 stderr**
  （`2>` 可见、`1>` 不可见）→ 父进程对两段都解析不到 `Tests:` 行 → 触发「致命：未产出可解析的
  Tests: 汇总行」→ 全量回归判 FAIL（见 §3「修复前」实证）。**修复**：改
  `stdio:["inherit","pipe","pipe"]`，捕获 stdout+stderr 并从合并文本解析（与 gates.mjs 自身
  `${r.stdout}\n${r.stderr}` 做法同款）。

- **附带修复（`--forceExit`）**：清单里 4 个真启 AppModule 的 spec（health / task-sync-command-port /
  c4-file-binding / privacy-sweep）经 AppModule 装配的飞书 `WSClient`（`@larksuiteoapi/node-sdk`）
  在 teardown 后仍持有不会自然关闭的重连句柄。默认多 worker 并行下 Jest 主进程会强杀 worker 子进程、
  句柄从未表现为问题；但 integration 段是 `--runInBand` 单进程跑、无外层 worker 池强杀它——**实测该进程
  真实永久挂起**（`timeout 60` 包裹：EXIT_CODE=124，60s 不自退）。故 integration 段加 `--forceExit`。
  `--forceExit` **不影响任何 pass/fail 判定**（jest-cli `readResultsAndExit()` 中退出码由
  `result.success` 在调用 forceExit 之前就已算好），纯 teardown 时机，不掩盖任何真实断言失败。

---

## 1. 根因诊断（代码证据，非猜测）

**现象**：全量套件（`apps/api`，Jest 30.4.2）在并行 worker 下每次有且仅有 1 个"移动的"flaky——失败 spec 在 `announcement-delivery.spec.ts`（`ann2-dev-gate.log`）与 `task-sync-outbox-worker.spec.ts`（`ann2-dev-gate3.log`）之间移动。锚定单跑永远全绿，migration PASS，代码本身没错。

**机器**：20 逻辑核 → Jest 默认 `maxWorkers ≈ 19`，全量并行开约 19 个 worker 进程。

**真实资源共享是根**：`apps/api` 有一批 spec 直连或经 AppModule 间接连**真实的、单一共享的 `DATABASE_URL` / `REDIS_URL`**。当它们被分到不同并行 worker 进程同时跑时互相争抢真实资源：

1. **`announcement-delivery.spec.ts`**（共享库，无 per-suite 隔离——`getTestDataSource()` 直连 `process.env.DATABASE_URL`）：用例调用 `store.claimWaitingBindingDue(50)`，其 SQL 是 `WHERE status='WAITING_BINDING' ... LIMIT 50`。别的并行 worker 同时往同一张共享表 `announcement_delivery_attempts` 写 `WAITING_BINDING` 行时，会挤占这 50 名额，令本用例目标行落榜 → `results.find(...)` 拿到 `undefined`（正是 `ann2-dev-gate.log` 的失败签名）。

2. **`announcement-delivery-crash.spec.ts`（CRASH 系列）**（同一张共享表）：CRASH 用例对共享表做 `ALTER TABLE "announcement_delivery_attempts" RENAME TO "..._unavailable"` 再改回。并行时任何其他 worker 在改名窗口内查询该表，会撞见真实 PostgreSQL "relation does not exist"——并行下的**主动破坏性 schema 变更**，让失败点在不同 spec 间"漂移"。

3. **`task-sync-outbox-worker.spec.ts`**（`CREATE DATABASE` 有 per-suite 库隔离，不是共享表问题）：起真实 Redis + 真实 BullMQ 两个 worker 真实竞速抢 job。系统级 20 路并行负载下 CPU 调度延迟，令"两 worker 各恰好抢到 1 个 job"的真实并发断言出现时序抖动（该文件 217-231 行已有前人注释：2026-07-15/16 两晚同一结论，此前把 timeout 120s→180s 仍不够）。

4. **★ 4 个经 AppModule 冷启动的 spec**（health / task-sync-command-port / c4-file-binding / privacy-sweep）：`Test.createTestingModule({imports:[AppModule]}).compile()` + `init()` 真实装配 TypeORM DataSource + Redis + BullMQ，往共享 PG 真实读写。这类无字面量关键字，WIP 首版清单漏检。

**结论**：并行基建问题，非产品 bug、非弱断言。修法=把真实 PG/Redis 集成套件从高并行池隔离出来串行跑，**绝不牺牲真崩溃/真并发/真 interval 保真度**。

### 需串行隔离的文件清单（23 个，判据=连真实 DATABASE_URL 或 REDIS_URL，逐个读代码确认；★=本版补入的 AppModule-boot 类）
```
★ src/health/health.spec.ts                                                   (真 boot：真 PG/Redis/BullMQ)
  src/infrastructure/managed-redis-client.spec.ts                             (直连真 REDIS_URL)
  src/modules/announcement/announcement-delivery-stats-real-integration.spec.ts (真 DATABASE_URL)
  src/modules/notification/announcement-delivery/announcement-delivery.spec.ts (共享 PG，claim 争抢)
  src/modules/notification/announcement-delivery/announcement-delivery-crash.spec.ts (共享表 ALTER RENAME)
  src/modules/recruitment/recruitment-batch-token.store.integration.spec.ts   (真 REDIS_URL)
  src/modules/task/task-batch-token.store.integration.spec.ts                 (真 REDIS_URL)
★ src/provider-contracts/openapi-generator.spec.ts                            (spawnSync 子进程 NestFactory.create(AppModule) 连共享 PG/Redis)
★ test/c4-file-binding.spec.ts                                                (真 boot：真 PG；Redis 为 ioredis-mock)
  test/feishu-write-worker-restart.integration.spec.ts
  test/notification-delivery-persistence.spec.ts
  test/notification-required-delivery-recovery.spec.ts
  test/notification-required-delivery-store.spec.ts
  test/privacy-sweep.spec.ts                                                  (真 boot：真 PG)
  test/public-projection.integration.spec.ts
★ test/task-sync-command-port.spec.ts                                         (真 boot："real PostgreSQL transaction")
  test/task-sync-incident.integration.spec.ts
  test/task-sync-incident-notification-migration.spec.ts
  test/task-sync-incident-recipients.spec.ts
  test/task-sync-outbox-migration.spec.ts
  test/task-sync-outbox-store.spec.ts
  test/task-sync-outbox-worker.spec.ts
  test/task-sync-snapshot-identity-migration.spec.ts
```
**保留在并行池的近名负例（正确排除）**：`external-integrations.spec.ts`（只有 REDIS_URL 字符串字面量、未连）、`task-sync-state-machine.spec.ts`（只测 env 处理逻辑）、`task-batch-token.store.spec.ts` / `recruitment-batch-token.store.spec.ts`（ioredis-mock，其 `.integration.spec.ts` 姊妹才连真实 Redis、已入清单）、`notification-delivery-protocol.spec.ts`（纯逻辑）。

---

## 2. 方案与理由（KISS + 保真度优先）

**选定：把 23 个真实 PG/Redis 集成套件隔离成串行组（`--runInBand`），其余快速单测维持默认高并行度。**（对应任务卡方向①，最简、零保真度损失。）

- **为什么不用「Jest 单 config 两 project、一并行一串行」**：Jest 的 `projects:[...]` **不支持 per-project `maxWorkers`**（它是全局/CLI 级选项，作用于整个跑的共享 worker 池），无法在一次 `jest` 调用里让 A project 高并发、B project 串行。
- **为什么不用方向②（CRASH 长等待改 fake-timers）**：会牺牲保真度——CRASH-4 的价值恰在观察**真实 `setInterval` 自动触发**的第 2/3 次 tick（不手调 runOnce），fake-timers 推进会把「真实定时器续跑」降级为「手动推进」，削弱 sol 审过的核心断言真实性。方向①无此代价。
- **为什么不只降 `maxWorkers`（方向③）**：单纯降并行度会拖慢全部快速单测，且不根治——只要破坏性 schema 变更（ALTER RENAME）的 spec 还与别的 spec 并行，撞库风险仍在。隔离串行是对因下药。

**实现**（`apps/api/scripts/run-tests.mjs`，只加/改编排层，不动既有叶子逻辑）：
- **锚定/单文件模式**（调用方传了 `--testPathPattern[s]`，如 gates.mjs 锚定步）：保持原样单段直跑，行为 0 变化。
- **全量回归模式**（未传 pattern）：父进程 `spawnSync` 自身两次子进程——
  - 段1 `--g55-segment=unit`：`testPathIgnorePatterns` 排除 23 集成文件，走默认高并行。
  - 段2 `--g55-segment=integration`：`testPathPatterns` 只匹配 23 集成文件 + `--runInBand` + `--forceExit`（详见 §0 附带修复）。
  - 两段顺序执行；父进程**捕获两段各自 stdout+stderr**，把各段 `Tests:` 汇总相加后**重打印一行同格式 `Tests: X failed, Y skipped, Z passed, N total`**（走 stdout），供外部 `gates.mjs` 的 `/^Tests:.*$/m` 原样解析。任一段非零退出/有 failed/拿不到某段汇总行 → 整体退出码 1，绝不静默假绿。

**未改动**：任何 `src/` 产品代码；任何 `.spec.ts` 的断言/超时/真实性质（真 SIGKILL、真 30s `setInterval`、真两 worker 竞速、真 PG/真 recovery 全部原样保留）；`jest.config.ts` 也未改。`git status` 仅 `run-tests.mjs` 一处 M。

---

## 2.5 B 的诚实修复：`task-sync-outbox-worker.spec.ts` 观测竞态加 `waitFor`

**问题（sol 脑暴查明，已定性）**：A（PG FK 违约/跨 suite 污染）由上面两段式编排根治；B 是另一个独立成因——`task-sync-outbox-worker.spec.ts` 第 1044-1050 行（"repairs multiple PostgreSQL-only batches but bounds each recovery tick" 用例）在 `worker.pause(true)`（不 drain）+ `TASK_SYNC_OUTBOX_CONCURRENCY=2` 的 autorun poll loop 场景下，`recovery.runOnce()` 刚把 job 灌入队列后立即同步读 `getState()` 断言 `"waiting"`：BullMQ 的 poll loop 可能在同一时刻已抢先 `moveToActive`，导致读到 `"active"` 而非稳定态 `"waiting"`——纯观测竞态（读太早），非产品逻辑缺陷。纯编排隔离（A 的修复）只降低碰撞概率、不能根治，因为该竞态发生在单个 suite 内部（同一进程内 worker 与断言的时序竞争），与跨 suite 并行争抢共享资源是两个不同维度的问题。

**修复**：在该断言前插入 `waitFor`，等到目标态 `"waiting"` 稳定出现后再断言（文件已有的 `waitFor(predicate: () => Promise<boolean>, timeoutMs=10_000)` 工具函数，全文件另有 ~15 处已用同款模式，此为同类同款加固，非新发明）：

```ts
// task-sync-outbox-worker.spec.ts:1044-1053（修复后）
for (const outbox of seeded) {
  const repaired = await context.queue.getJob(
    taskSyncOutboxJobId(outbox.outboxId, 1),
  );
  if (repaired) {
    repairedCount += 1;
    // G55-B：worker 处于 pause(true)（不 drain）但 concurrency:2 的 autorun
    // poll loop 仍可能在 recovery.runOnce() 刚把 job 灌入队列的同一时刻抢先
    // moveToActive，导致此处immediate读到"active"而非稳定态"waiting"——纯
    // 观测竞态，非产品逻辑问题。用 waitFor 等到目标态稳定出现再断言，退出
    // 条件仍是断言本身的目标值"waiting"，超时即 throw（fail），不放宽为
    // "非active即可"、不改期望值。
    await waitFor(async () => (await repaired.getState()) === "waiting");
    expect(await repaired.getState()).toBe("waiting");
  }
}
```

**滑坡守则（硬，逐条自证遵守）**：
1. **退出条件仍是断言的目标态**——`waitFor` 的 predicate 就是 `getState() === "waiting"`，与后面 `expect(...).toBe("waiting")` 断言的期望值完全一致，不是另一个更宽松的条件。
2. **超时即 fail**——沿用文件既有 `waitFor` 实现，10s 内轮询不到目标态会 `throw new Error("Timed out waiting for worker state")`，Jest 视为用例失败，不静默通过。
3. **绝不放宽期望值**——期望值仍是字面量 `"waiting"`，未改成 `"active"`、未改成 `not.toBe("undefined")` 之类弱化写法，也未删除 `waitFor` 之后紧跟的原始 `expect` 断言（保留双重确认：等待稳定态 + 显式断言，而非只留等待、省略断言）。

**排查范围（同类无 waitFor 的即时 getState 读，逐处复核结论）**：全文件另有 8 处直接 `expect(await x.getState()).toBe("delayed")`（行 823/874/899/907/934/991/1213/1297，均检查 `"delayed"` 而非 `"waiting"`/`"active"`）。逐处复核：这些均发生在（a）job 刚 `queue.add(..., {delay: N})` 之后、无并发 worker 竞争窗口（如 874 行的独立探针 Worker 尚未处理该 job），或（b）`delay` 取值达到 60s～30min 量级（如 796-798/1097 行 `1_000` 个 `retryWait` 的 expired-lease 批次），在测试同步执行窗口内 BullMQ 物理上不可能把其提前促为 `waiting`/`active`。这类判据与 1050 行"`pause(true)` 但 poll loop 仍在跑、job 立即可被抢"的竞态结构不同——不属于本次任务描述的观测竞态类别，故未加 `waitFor`（若强行加会是无意义的空转，不改变任何行为，也不是"同类"）。第二处 `pause(true)`（行 1081，"caps a large expired-lease batch..."用例）用的是聚合 `getJobCounts()` 断言 `{active:0, delayed:1000, waiting:0}`——这些 job 是真实过期租约恢复出的 `retry_wait` 批次，走真实未来延迟（非立即 `waiting`），worker 无法在测试同步窗口内提前促为 `active`，同样不属此竞态类别。
**结论：本文件仅 1 处（1044-1050/现 1044-1057）需要加固，已加固；未发现同类遗漏。**

**改动范围**：仅 `apps/api/test/task-sync-outbox-worker.spec.ts` 一处（插入 1 行注释块 + 1 行 `waitFor` 调用），未改任何断言期望值、未改任何超时时长、未碰 ANN-2 CRASH 系列真崩溃测试。

---

## 3. 硬验证证据

### 3.0 修复前（首次 gates 全量，暴露缺陷 B）
```
[gates] ✅ lint(api) — exit=0
[gates] ✅ tsc --noEmit — exit=0
[gates] ✅ 锚定 announcement-delivery\.spec\.ts$ (≥37) — Tests: 37 passed, 37 total
[gates] ❌ 全量回归 — Tests: 0 failed, 0 skipped, 0 passed, 0 total
[G55] 致命：分段 integration (serial --runInBand) 未产出可解析的 "Tests:" 汇总行。
```
（integration 段实际 249 passed 已在 stderr 输出，只是父编排没捕到 → 定位为缺陷 B。）

### 3.1 单文件锚定不受影响
`node run-tests.mjs --testPathPattern="announcement-delivery\.spec\.ts$"` → `Tests: 37 passed, 37 total`（与改动前一致）。

### 3.2 集成段单独串行跑（23 套件，修复后）
`node run-tests.mjs --g55-segment=integration`：`Test Suites: 23 passed, 23 total` / `Tests: 249 passed, 249 total` / `Time: 205.045 s`（`--forceExit` 正常收尾，无挂起）。

### 3.3 编排自验（stdout/stderr 分开捕获，确认解析路径）
```
· unit (parallel):                    0 failed, 1581 passed, 0 skipped, 1581 total（9.8s）
· integration (serial --runInBand):   0 failed,  249 passed, 0 skipped,  249 total（225.3s）
Tests:       0 failed, 0 skipped, 1830 passed, 1830 total   ← 父进程重打印、走 stdout、gates 首次匹配命中
```

### 3.4 全量门禁连跑（本卡收队判据；gates.mjs 全量注入 `mediahub\.env`，`CI=true`，PATH 含 corepack shim，锚定 `announcement-delivery\.spec\.ts$` ≥37，全量回归 ≥1830）

两批独立跑批，共 **5 次尝试，4 次真正跑完全量且全绿 0 fail**；1 次是环境级进程崩溃（未跑到任何测试判定阶段，不计入"通过"也不计入"失败"）。原始汇总行如实引用如下（`g55-3x-summary.txt` / `g55-3x-summary-post-waitfor.txt`，worktree 根、git 未跟踪的跑批日志，随本次提交清理，内容已完整搬入本节，不因删除文件而丢证据）：

#### 第一批 — `g55-3x-summary.txt`（A 的两段式编排修复落地后、B 的 waitFor 加固前，2 次，全绿）

```
##### RUN 1: exit=0 elapsed=310.77459s #####
GatesJson: GATES_RESULT_JSON:{"pass":true,"steps":[
  {"name":"lint(api)","pass":true,"key":"exit=0"},
  {"name":"tsc --noEmit","pass":true,"key":"exit=0"},
  {"name":"锚定 announcement-delivery\.spec\.ts$ (≥37)","pass":true,"key":"Tests:       37 passed, 37 total"},
  {"name":"全量回归","pass":true,"key":"Tests:       0 failed, 0 skipped, 1830 passed, 1830 total"}]}

##### RUN 2: exit=0 elapsed=389.3608528s #####
GatesJson: GATES_RESULT_JSON:{"pass":true,"steps":[
  {"name":"lint(api)","pass":true,"key":"exit=0"},
  {"name":"tsc --noEmit","pass":true,"key":"exit=0"},
  {"name":"锚定 announcement-delivery\.spec\.ts$ (≥37)","pass":true,"key":"Tests:       37 passed, 37 total"},
  {"name":"全量回归","pass":true,"key":"Tests:       0 failed, 0 skipped, 1830 passed, 1830 total"}]}
```

#### 第二批 — `g55-3x-summary-post-waitfor.txt`（B 的 waitFor 加固落地后，3 次尝试）

```
env loaded. DATABASE_URL set: True  REDIS_URL set: True

##### RUN 1 START 2026年07月17日 12:30:41 #####
##### RUN 1: exit=0 elapsed=326s #####
GatesJson: GATES_RESULT_JSON:{"pass":true,"steps":[
  {"name":"lint(api)","pass":true,"key":"exit=0"},
  {"name":"tsc --noEmit","pass":true,"key":"exit=0"},
  {"name":"锚定 announcement-delivery\.spec\.ts$ (≥37)","pass":true,"key":"Tests:       37 passed, 37 total"},
  {"name":"全量回归(≥1830)","pass":true,"key":"Tests:       0 failed, 0 skipped, 1830 passed, 1830 total"}]}

##### RUN 2 START 2026年07月17日 12:36:07 #####
##### RUN 2: exit=1 elapsed=23s #####
GatesJson: GATES_RESULT_JSON:{"pass":false,"steps":[
  {"name":"lint(api)","pass":true,"key":"exit=0"},
  {"name":"tsc --noEmit","pass":false,"key":"exit=3221225794"},
  {"name":"锚定 announcement-delivery\.spec\.ts$ (≥37)","pass":false,"key":"exit=3221225794 无Tests汇总行"},
  {"name":"全量回归(≥1830)","pass":false,"key":"exit=3221225794"}]}

##### RUN 3 START 2026年07月17日 12:36:31 #####
##### RUN 3: exit=0 elapsed=300s #####
GatesJson: GATES_RESULT_JSON:{"pass":true,"steps":[
  {"name":"lint(api)","pass":true,"key":"exit=0"},
  {"name":"tsc --noEmit","pass":true,"key":"exit=0"},
  {"name":"锚定 announcement-delivery\.spec\.ts$ (≥37)","pass":true,"key":"Tests:       37 passed, 37 total"},
  {"name":"全量回归(≥1830)","pass":true,"key":"Tests:       0 failed, 0 skipped, 1830 passed, 1830 total"}]}

##### ALL 3 RUNS COMPLETE #####
```

**RUN2（第二批）如实定性——不粉饰成"全部干净"**：该次不是"某条测试用例 failed"，而是**跑批工具在这个时间点根本没有真正执行到测试判定阶段**：`tsc --noEmit` 这一个门禁步骤自身就以 `exit=3221225794`（十进制形式的 `0xC0000142`，Windows `STATUS_DLL_INIT_FAILED`，进程/DLL 初始化失败）整体退出，23 秒内连 TypeScript 类型检查都没跑完；后续"锚定""全量回归"两步因此连一行 `Tests:` 汇总都没拿到，按"未产出可解析结果"规则判 `pass:false`。**0 个测试用例被 Jest 实际评估过**，不能算回归结果，只能算"这次尝试作废"。定位：该时间点机器上并发存在其他 worktree 的重活门禁在跑，资源争抢触发了 Windows 层面的进程初始化失败，与本卡两处代码改动（A 的编排 / B 的 waitFor）的正确性无关。**不把这次崩溃粉饰成"全部干净"，也不藏起来不提。**

**结论**：两批合计 5 次尝试，**4 次真正跑完全量、全部 0 failed 0 skipped、1830 passed 1830 total、锚定 announcement-delivery 稳定 37/37**；1 次环境级进程崩溃如实记录在案。

补充（额外留痕，不计入上述"5 次"判据但一并如实披露，避免选择性隐瞒）：worktree 内另留有一份独立更早跑批产生的 gates 原始日志 `g55-gate-clean3-run.log`（`*.log` 已被 `.gitignore` 排除、不入库），同样 `pass:true`、lint/tsc/锚定 37/37/全量 1830 passed 全绿，与上述结论一致，不再展开引用。

---

## 4. 保真度未损证明（mutation 验红）

**目的**：证明本卡的两段式隔离编排（把 CRASH 系列纳入 `--runInBand` 串行集成段）没有以任何方式弱化 ANN-2 CRASH 真崩溃测试的判定力——真掏空产品代码的容错逻辑，测试必须能变红。

**掏空点**：`apps/api/src/modules/notification/announcement-delivery/announcement-delivery-recovery.service.ts` 第 93-100 行 `onApplicationBootstrap()` 里 `setInterval` 回调的 `.catch()` 分支。原实现只记一行 `logger.error(...)` 后静默吞掉异常、让 `setInterval` 继续按周期自动调度下一次 tick；临时改成异常发生后额外调用 `clearInterval(this.interval)`，模拟"tick 抛错被错误地实现成停止调度"这一类真实回归——**这正是 `announcement-delivery-crash.spec.ts` 第 613-616 行注释里 CRASH-4 明确点名要杀死的缺陷类型**（"若产品代码把 tick 抛错错误地实现成停止调度……这里会真实超时失败——这正是本测试要杀死的那类缺陷"）。

```diff
     this.interval = setInterval(() => {
       void this.runOnce().catch(() => {
         this.logger.error("Announcement delivery recovery tick failed");
+        // G55 MUTATION-DRILL（临时，已 git checkout 还原）
+        if (this.interval !== undefined) clearInterval(this.interval);
       });
     }, this.recoveryIntervalMs);
```

**验红命令**（单文件锚定模式，绕开两段编排、直接调用 Jest——与 gates.mjs 对 `announcement-delivery.spec.ts` 的锚定步同款调用方式）：
```
node apps/api/scripts/run-tests.mjs --testPathPattern="announcement-delivery-crash\.spec\.ts$"
```

**结果（掏空后，`g55-mutation-crash-run.log`）**：
```
FAIL src/modules/notification/announcement-delivery/announcement-delivery-crash.spec.ts (92.366 s)
  ● ... › [CRASH-4] onApplicationBootstrap() 注册的真实 setInterval 在某次自动 tick 因数据库异常失败后，
    下一次自动 tick 仍照常触发并完成投递（全程不手调 runOnce）

    Timed out waiting for ANN-2 crash suite state

      at waitFor (...announcement-delivery-crash.spec.ts:99:46)
      at Object.<anonymous> (...announcement-delivery-crash.spec.ts:617:9)

Test Suites: 1 failed, 1 total
Tests:       1 failed, 4 passed, 5 total
Time:        92.965 s
EXIT_CODE=1
```
CRASH-4 精确按其自身文档承诺的失败模式变红（等待第三次自动 tick 把投递状态推进到 `SENT` 超时），CRASH-1/CRASH-2/CRASH-3 及本文件另一用例保持绿——mutation 命中的是它设计要防的那一类缺陷，不是误伤别的用例，证明该测试不是量身摆拍的空跑，是真的在断言真实的 `setInterval` 容错行为。

**还原**：`git checkout -- apps/api/src/modules/notification/announcement-delivery/announcement-delivery-recovery.service.ts`，`git status --short` 确认该文件不再出现在改动列表（仅 `run-tests.mjs`/`task-sync-outbox-worker.spec.ts` 保留为本卡真实改动）。

**结论**：两段式隔离编排只改变了 CRASH 系列所在的进程调度方式（从"与其它 spec 混在同一并行池"改为"和另外 22 个真连接 spec 一起 `--runInBand` 串行"），未触碰任何断言、超时或测试逻辑；掏空产品代码后 CRASH-4 依旧能在该编排下被 Jest 判定为 failed 并传导为非零退出码，保真度未被削弱。

---

## 5. 铁律遵守声明
- 未碰产品逻辑（`src/` 目录仅 §4 mutation drill 临时改过 1 行、已 `git checkout` 还原，最终 diff 为 0）、未碰其它分支、未弱化任何真实性。
- 提交改动文件共 2 处：
  - `apps/api/scripts/run-tests.mjs`（纯执行编排：23 文件隔离清单 + 两段编排捕 stderr + integration 段 forceExit）；
  - `apps/api/test/task-sync-outbox-worker.spec.ts`（§2.5 的 B 修复：1 处 `waitFor` 消除观测竞态，未改任何断言期望值/超时）。
- `DELIVERY-G55.md` 随本次提交一并 `git add`（与仓库既有惯例一致，见 `DELIVERY-G42.md`/`DELIVERY-ANN2-CORE.md` 等同类交付文档均已入库）；原始跑批日志不入库——`g55-3x-summary.txt`/`g55-3x-summary-post-waitfor.txt` 的完整结果原文已逐字搬入 §3.4，随后从 worktree 删除，不产生未提交残留；`g55-3x-summary-post-waitfor.txt.watching` 系跑批期间的临时监视文件，内容为空，直接删除；`g55-*.log` 系列已被 `.gitignore` 的 `*.log` 规则排除，本就不会进入提交（同类先例：仓库历史未见任何 `*.log` 被提交）。
