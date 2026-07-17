文档：DELIVERY-4F-MERGE.md
任务：Task 4F（三方同步生产化）S1–S3 合并进 dev
worktree：`E:\Agent program\CMC_ERP\mediahub\wt\4f-merge`，分支 `feature/task4f-merge`
基线 dev = `504e658`；合并来源 = `12f3ac2`（`fix/task4f-s3-gates-hang`，S1三方对账+S2 executor+S3幂等/冲突冻结字段级收窄，R3b 审计返修最终提交，按 docs\00 2026-07-15 裁决，禁用 `b32335c` 半成品）
合并提交：`0e6d0ba`（`git merge --no-commit --no-ff 12f3ac2` → 人工核实 → commit）
日期：2026-07-17

---

## 1. 结论摘要

- `12f3ac2` 已合入 `feature/task4f-merge`（尚未合 dev，留待 leader 最终合并）。
- git 3-way 自动解决全部 30 个改动文件，**无冲突标记残留**（`grep -rl "^<<<<<<<"` 全仓 0 命中）。
- 合并树全量回归（通过 G55 两段编排）：**0 failed, 0 skipped, 1928 passed, 1928 total，首次即绿**（dev 基线 1854，净新增 74）。
- lint(api) PASS，`tsc --noEmit` PASS。
- 迁移真验：`--reverts 1` PASS（36 迁移落库）+ 额外 `--reverts 7` PASS（专门核实到 4F 自己的迁移，见 §4 说明为何 1 不够）。
- openapi.json / dto 生成物：零 diff（4F 未新增任何 REST 端点，纯内部对账逻辑）。
- mutation 抽验：reconcile 幂等键（`task-sync.service.ts:374`）刻意改回旧 bug（`binding.id`→`runId`），对应 G36 断路测试立即变红（16 之 1 failed），复原后重新 16/16 绿——证明 4F 的测试在合并树里**真的在跑**，不是被 skip 或被 G55 清单漏掉。
- G55 串行隔离清单已补 3 个 4F 新增的真 PG 集成 spec；1 个新增 spec（executor）逐行核实为本地 HTTP、非真实 PG/Redis，判定不需要补。

---

## 2. 冲突清单与调和方式

`git merge --no-commit --no-ff 12f3ac2` 在当前 worktree（HEAD=dev@504e658）执行，**Git 自动完成全部合并，无一处需要人工编辑冲突标记**。之所以能全自动，是因为逐文件核实后，"双方都改过"的交集只有 3 个文件，其余 27 个文件 dev 自 4F 分叉点 `cd2c206` 起从未触碰（`git diff --stat cd2c206 504e658 -- <file>` 全部空输出），等同净新增：

| 文件 | dev 侧改动 | 4F 侧改动 | 调和结果（人工逐行核实） |
|---|---|---|---|
| `apps/api/src/modules/task-sync/task-sync.worker.ts` | 波P(G50) `@Processor` 单参数→两参数写法修正 + `concurrency=2`（64行，含大段决策依据注释） | S3 新增 `TaskSyncSuccessSink` 构造参数注入 + `process()` 末尾 `successes.reportSuccessfulSettlement()` 调用 | 两处改动落在同一文件不同区域（decorator 头部 vs constructor 参数列表/方法体尾部），Git 3-way 精确切分。人工读取合并后文件（130-203行）确认：`@Processor(options, {concurrency:2})` 两参数写法与波P注释完整保留，`successSinkProvider`/`successes` 注入完整保留，两者共存无冲突。 |
| `apps/api/test/task-sync-incident.integration.spec.ts` | G39 `jest.setTimeout(60_000→120_000)` + 注释 | 4F 对该文件的改动无重叠行 | 合并后确认 `jest.setTimeout(120_000)` 保留（G39 硬化未被吞掉）。 |
| `apps/api/test/task-sync-outbox-worker.spec.ts` | G39 `jest.setTimeout(120_000→180_000)` + G55-B `waitFor(getState()==='waiting')` 竞态修复（22行） | S3 新增 `RecordingSuccessSink` + 2 个成功哨兵用例 + 1 个"缺失 successSinkProvider 应抛错"用例（176行） | 合并后确认 `jest.setTimeout(180_000)` 与 G55-B 的 `waitFor` 均保留（第255行、第1148-1153行），4F 新增的 3 个 `it(...)` 用例并入无冲突（见 §3 全量回归数字含这些用例）。 |

其余 27 个文件（含新迁移 `1783350000000-complete-task-sync-reconciliation.ts`）dev 侧零改动，纯 4F 净新增，无需调和。

**逐行验证方法**：对每个交集文件分别跑 `git diff cd2c206 504e658 -- <file>`（dev 侧改了什么）与 `git diff cd2c206 12f3ac2 -- <file>`（4F 侧改了什么），确认两侧改动落在不重叠的代码区域后，再读合并后的最终文件内容逐行核对两侧改动是否都完整存在（非"git 说没冲突就信"，是人工二次读码确认语义正确）。

**task-sync-worker.module.ts 的特别说明**：`git status` 把它标为 `M`（而非 `A`），原因是该文件在合并基线 `cd2c206` 时已存在（S3 之前的旧版本，无 successSink），dev 自 `cd2c206` 起未再改过它，4F 单方面加了 `successSinkProvider` 字段与校验函数。属于"dev 侧零改动"类，非真实双方冲突交集，`diff --strip-trailing-cr` 核实合并后文件与 `12f3ac2` 版本内容字节级一致（唯一差异是 Windows `core.autocrlf` 产生的 CRLF/LF 行尾噪音，非实质差异）。

**G48（`task-batch-token.store.ts` 原子 Lua）**：核实该文件从未出现在 4F 的 30 个改动文件清单中（`git diff --stat cd2c206 12f3ac2 -- apps/api/src/modules/task/task-batch-token.store.ts` 空输出），与 4F 无文本交集，任务简报中列为"风险点"是预防性提示，实际不构成冲突。

---

## 3. 全量回归实测数（如实报数）

### 3.1 主验证：`gates.mjs` 全量（通过 `apps/api/scripts/run-tests.mjs` 的 G55 两段编排：unit 并行段 + integration `--runInBand` 串行段）

```
[gates] ✅ lint(api) — exit=0
[gates] ✅ tsc --noEmit — exit=0
[gates] ✅ 全量回归 — Tests:       0 failed, 0 skipped, 1928 passed, 1928 total
```

**首次运行即绿，无需复跑**。dev 基线（任务简报给定）= 1854，合并树 = 1928，净新增 74（不是逐张卡"12+47+270+18+132+16+…"字面相加——那些历史数字里有大量彼此嵌套/累计重复计数，如"S1+metadata 270"本身已包含"既有 47"；74 是本次合并树相对 dev 基线的真实净增量，如实报告，不用旧分支自称数字冒充）。

### 3.2 辅助验证：`--mod "task-sync.*\.spec\.ts$"` 锚定模式（**不经过 G55 编排**，Jest 默认高并行直跑）

```
Test Suites: 1 failed, 18 passed, 19 total
Tests:       1 failed, 514 passed, 515 total
```

失败用例：`test/task-sync-outbox-worker.spec.ts` › `"delivers duplicate transport jobs to two real workers while PostgreSQL claims and executes once"`。

**这不是本次合并引入的新问题，是 G55 自己文档化过的已知 flaky 类别的精确复现**——`run-tests.mjs` 头部注释（G55 段落）原文写明该用例"起真实 Redis + 真实 BullMQ 两 worker 竞速，系统级并行负载下 CPU 调度延迟令'两 worker 各恰好抢到 1 个 job'的真实并发断言时序抖动"。`--testPathPattern` 锚定模式按脚本设计"保持历史行为，单段直跑，不受 G55 编排影响"（脚本第204-207行注释），所以 19 个 task-sync spec 文件会被 Jest 用默认高并行度同时跑，其中两个真实起 Redis worker 的文件同时争抢时序，正是 G55 要隔离的场景。**这恰好反向证明了 G55 编排本身的必要性**：同一份代码，走 G55 两段编排（3.1，把该文件放进 `--runInBand` 串行段）→绿；不走编排、放任 Jest 并行→复现已知 flaky。不代表 4F 代码或本次合并有问题。

### 3.3 mutation 前后对照（见 §5）——回归证明 4F 测试真实生效，非本节重复列出。

---

## 4. 迁移真验

4F 新增 1 个迁移文件：`1783350000000-complete-task-sync-reconciliation.ts`。

**偏离留痕**：任务简报给的命令是 `verify-migration.mjs --reverts 1`，但合并树里 4F 的迁移**不是最新一个**——dev 自 `cd2c206` 分叉后，其它 6 支波次（PUB-1/ANN-2/G62/G47等）陆续在其之后追加了 6 个更晚时间戳的迁移（`1783360000000`～`1783430000000`）。`--reverts 1` 只会撤销最新的 `1783430000000-add-landing-hero-...`，**根本不会触达 4F 自己的迁移的 `down()`**。为了真正验证 4F 迁移本身的 up/down/re-up 安全性，额外多跑了一次 `--reverts 7`（撤到并越过 4F 的迁移再重新 up）。两次都留证据：

```
--reverts 1（按简报字面执行）：
[migverify] ✅ migration:run(空库全量up) — exit=0
[migverify] ✅ typeorm_migrations 落库证据 — 临时库已执行迁移数=36
[migverify] ✅ migration:revert #1/1 — exit=0
[migverify] ✅ migration:run(re-up) — exit=0
MIGVERIFY_RESULT_JSON:{"pass":true,"reverts":1,...}

--reverts 7（真正覆盖到 4F 自己迁移的 down()，本轮额外补做）：
[migverify] ✅ migration:run(空库全量up) — exit=0
[migverify] ✅ typeorm_migrations 落库证据 — 临时库已执行迁移数=36
[migverify] ✅ migration:revert #1/7 ~ #7/7 — 全部 exit=0（#7 即 CompleteTaskSyncReconciliation1783350000000 自身的 down()）
[migverify] ✅ migration:run(re-up) — exit=0
MIGVERIFY_RESULT_JSON:{"pass":true,"reverts":7,...}
```

两次均在一次性 docker `postgres:15` 临时容器上跑（不触碰共享 dev 库），跑完自动清理，`docker ps -a` 复核确认无残留容器。

**时序冲突核实**：`1783350000000` 落在既有 `1783340000000` 与 dev 独立新增的 `1783360000000` 之间；逐个 grep 该区间内 6 个 dev-only 迁移文件，确认无一处再碰 `sync_runs`/`sync_outbox`/`sync_snapshots`/`sync_batches`/`task_sync_bindings` 或 `notification_trigger_event_enum`（唯一一处字面匹配是注释提及，非 DDL），无时序/表级冲突。

**共享 dev 库同步**：按 docs\07 环境要求执行 `node apps/api/scripts/migrate.js run`（cwd=apps/api，注入 `.env`），返回"已执行 0 个迁移"——直接查询共享库 `typeorm_migrations` 表确认 `CompleteTaskSyncReconciliation1783350000000` 已在列（大概率是 4F 原分支开发期间已针对同一共享 PG 验证过而落库，未曾撤销）。**附带发现（非本任务范围，如实记录不处理）**：共享库里还有一条更新的 `AddConversationSessionOrigin1783440000000`，但全仓（含所有分支）`git log --oneline --all` 搜不到对应迁移文件——说明另有代理正在用同一份共享 PG 做尚未提交的工作，与本次 4F 合并无关，未触碰、未回滚，仅记录供 leader 知悉环境是活的共享资源。

---

## 5. mutation 抽验证据（证明 4F 测试真的在跑）

抽验目标：`apps/api/src/modules/task-sync/task-sync.service.ts:374` 的 reconcile 幂等键——这正是 G36（`c3dc3fa`）修的那处（把 incident 去重键从 `reconcile/${runId}/${field}`（每次对账 runId 都变，导致重复插入 incident 行）改成 `reconcile/${binding.id}/${field}`（binding 级稳定去重）。

**步骤与证据**：

1. **基线**：`test/task-sync-reconciliation.integration.spec.ts` 单独跑 → `Tests: 16 passed, 16 total`（与 docs\00 记录的 S3 历史数字"16/16"一致）。
2. **注入 mutation**：把第374行 `incidentKey: \`reconcile/${binding.id}/${outcome.field}\`` 改回旧 bug 写法 `incidentKey: \`reconcile/${runId}/${outcome.field}\``。
3. **再跑同一 spec** → **立即变红**：
   ```
   FAIL test/task-sync-reconciliation.integration.spec.ts
     ● ... › rejects a context-incomplete status command and creates a durable incident
       expect(received).toHaveLength(expected)
       Expected length: 1
       Received length: 2
       Received array: [
         {"incidentKey": "reconcile/d1efad8f-.../status", ...},
         {"incidentKey": "reconcile/9f50aeb7-.../status", ...}
       ]
   Tests: 1 failed, 15 passed, 16 total
   ```
   失败现象精确复现 G36 修复前的原始 bug：同一 binding 的重复对账因为 `runId` 每次不同，产生两条不同 `incidentKey` 的 incident 行，而不是复用同一条（测试断言"第二次对账应命中同一行、长度仍为1"直接被打破）。
4. **复原 mutation**：改回 `binding.id` 版本，`git diff` 确认与合并提交零差异。
5. **复跑确认恢复绿**：`Tests: 16 passed, 16 total`。

结论：4F 的核心逻辑测试**不是**装饰性存在——真实改一行核心代码，对应测试真实报红；这条 spec 也不在任何 skip/ignore 清单里（已在 G55 串行清单中，见 §6），合并后照常参与全量回归（§3.1 的 1928 里包含它）。

---

## 6. G55 串行隔离清单核实与补充

`apps/api/scripts/run-tests.mjs` 的 `G55_INTEGRATION_SPECS`（真实连接 PG/Redis、需要 `--runInBand` 串行跑、避免与其它并行 worker 争抢共享库的清单）原有 23 个文件，其中已含 4F 之前就存在的 5 个 task-sync 相关文件（`task-sync-command-port.spec.ts` / `task-sync-incident.integration.spec.ts` / `task-sync-incident-notification-migration.spec.ts` / `task-sync-outbox-store.spec.ts` / `task-sync-outbox-worker.spec.ts` / `task-sync-snapshot-identity-migration.spec.ts`）。

本次合并给 4F 新增的 4 个 spec 文件逐一读代码核实真实连接情况：

| 新增 spec | 判据 | 是否真连 PG/Redis | 处置 |
|---|---|---|---|
| `test/task-sync-production-migration.spec.ts` | 字面量 `throw new Error("DATABASE_URL is required...")` + `new DataSource(...)` | 是（(1)类：直连字面量） | **已补入清单** |
| `test/task-sync-reconciliation.integration.spec.ts` | 字面量 `DATABASE_URL is required` + `getDataSourceToken()`（经 AppModule） | 是（(1)+(2)类） | **已补入清单** |
| `test/task-sync-run-finalizer.integration.spec.ts` | `throw new Error("DATABASE_URL is required for the finalizer suite")` + `getDataSourceToken()`，describe 标题即 `"real PostgreSQL"` | 是（(1)+(2)类） | **已补入清单** |
| `test/task-sync-feishu-executor.integration.spec.ts` | 全文件 844 行 grep `DataSource\|Redis\|DATABASE_URL\|REDIS_URL\|TestingModule\|AppModule` **0 命中**；实际起本地 `node:http` server 模拟飞书协议端点 | 否 | **判定不需要补入**，已在清单旁加注释说明排除理由 |

改动位置：`apps/api/scripts/run-tests.mjs` 第105-133行（`G55_INTEGRATION_SPECS` 数组）+ 第60-68行头部计数注释（23→26，附变更说明）。`node --check` 语法自检通过。

**为何这次没有重新引入 flaky**：§3.1 的全量回归数字（1928/1928，0 failed）本身就是"G55清单已正确覆盖新增真连接 spec"的直接证据——如果漏补，这 3 个新文件会和其它并行 unit 测试同时跑，大概率复现与 §3.2 相同的真实资源竞争抖动；既然全量回归首次即绿，说明清单补充是有效的、不是"看起来对但没验证"。

---

## 7. 未触及/明确不在本次范围

- `app.module.ts` 未被 4F 任何一个提交触碰（`git diff --stat cd2c206 12f3ac2 -- apps/api/src/app.module.ts` 空输出）——生产 executor/success sink 仍未接入真实启动路径，`TaskSyncWorkerModule.register()` 尚未在 `app.module.ts` 里以真实 Feishu executor 调用。这不是本次合并遗漏，是 4F S1-S3 的既定范围边界（S4+ 才做生产装配），docs\00/docs\30 对此描述一致，本次未改变该边界。
- 前端三端（admin-console/mobile-portal/landing）、其它波次（G48/G55 自身逻辑代码/波B/波D等）均未触碰，仅在 §2/§6 做了必要的交集核实与只读式补充（G55清单是配置数据，非产品逻辑改动）。
- 全仓 `grep -rn ": any\b|<any>|as any\b"` 对 4F 新增 6 个核心源文件（`task-sync.service.ts`/`task-sync-run-finalizer.service.ts`/`task-sync-success.sink.ts`/`task-sync-feishu.executor.ts`/`task-sync-observation.service.ts`/`task-sync-feishu.contracts.ts`）0 命中，`lint(api)` 全仓通过，无 any 红线核实达标。

---

## 8. 遗留给 leader 的下一步

本 worktree（`feature/task4f-merge`@`0e6d0ba` + 本次 G55 清单补充提交）已就绪，可供 leader 决定是否/何时把 `feature/task4f-merge` 合入 `dev`（本任务范围只做到"合并树验证通过"，按分工不越权直接推 dev）。合入 dev 时序上仍需 leader 注意：dev 分支自本 worktree 拉取基线 `504e658` 后可能又前进（例如 §4 提到的 `AddConversationSessionOrigin1783440000000` 暗示有未提交的并行工作），建议合并前重新核对 `git merge-base --is-ancestor 504e658 dev` 是否仍成立，必要时 rebase/重新验证一次全量回归。
