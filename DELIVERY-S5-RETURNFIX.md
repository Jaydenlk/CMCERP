# S5 夜间对账 cron —— sol 补审返修交付（Q3-B 状态误报 + processing 残留 + stale-test）

分支：`integration/s5-merge`（返修基于 HEAD `700f01a`）。依据：`AUDIT-S5-SOL-RE.md`
"给 leader 的建议改法清单"。**未合并进 dev，未跑全量门禁**（按分工，留给集成 agent）。

---

## ①〈#1 最高优先级〉sweepConflictedBindings 失败真实进 batch status

**改法**：`task-sync-reconciliation-batch.service.ts`

- `sweepConflictedBindings()` 返回值从裸 `Promise<number>`（`recovered`）改成
  `Promise<{ recovered: number; failed: number }>`——每个 binding 的
  `resolveBindingConflict()` 异常仍然 per-binding `try/catch`（不中断整轮扫描，
  这条设计沿用不变），但现在 `failed` 计数会真实累加并向上返回，不再是单纯记日志、
  异常信息在函数边界外完全消失。
- `runLocked()` 的 `hasFailures` 判定新增一项 `conflictSweep.failed > 0`——与既有
  `activeTally.failed > 0`/`missingBindingsCount > 0`/`orphanDocumentsCount > 0`/
  `missingBitableRecordsCount > 0` 四项并列参与判定。`SyncBatchStatus` 枚举
  （`pending|processing|succeeded|failed|conflicted`，`entities/sync-batch.entity.ts`）
  里没有 `degraded` 这个态，沿用既有"任何一类扫描失败 → `failed`"同款语义，不新增
  枚举值、不动 schema。
- `renderSummary()` 新增 `conflictSweepFailed` 字段，`status="failed"` 且
  `conflictSweepFailed>0` 时在文案里追加"，冲突恢复检查失败 N"，让运维看到
  "存在失败"时能对上具体是哪一类失败（不加这行的话，`failed`/`missingBindings`/
  `orphan`/`missingBitable` 四个数字全是 0，会让人误以为是系统 bug）。

修复前的真实缺陷（sol 原话，已用代码逐行核实为真）：当晚 active sweep 全部干净
（零冲突零失败），但 `sweepConflictedBindings()` 对每一个历史遗留 conflicted
binding 的恢复检查全部抛异常时，批次状态依然被判 `"succeeded"`（全绿），
`notifyAdmins()` 依然向管理员推送"夜间对账批次全绿"的飞书消息——一次真实的状态
误报，对"专门发现对账差异"的系统是打穿性缺陷。修复后：同一场景批次状态判
`"failed"`，摘要文案不含"全绿"。

### mutation 双向证据（新增 spec：`test/task-sync-reconciliation-batch-conflict-sweep-failure.integration.spec.ts`）

真 Postgres + `createSafeTestingModule` 冷启动真实 `TaskSyncModule`，
`.overrideProvider(TaskSyncRunFinalizerService)` 换成一个总是对
`resolveBindingConflict()` 抛异常的桩；只种 1 条 `status='conflicted'` 的
binding、0 条 `active` binding（隔离断言，不与 active-sweep 失败路径混在一起，
也因此不需要任何飞书网络桩/env）。

- **修复在场**：`npx jest ... task-sync-reconciliation-batch-conflict-sweep-failure...`
  → `1 passed`（断言 `batchRows[0].status` 既 `not.toBe("succeeded")` 又
  `toBe("failed")`，`summary` 不含"全绿"）。
- **掏掉修复**（把 `hasFailures` 里的 `conflictSweep.failed > 0` 临时注释掉，
  还原成吞异常的原始 bug 行为）→ 重跑同一 spec：**变红**，实测失败信息：
  ```
  Expected: not "succeeded"
  ● ... expect(batchRows[0].status).not.toBe("succeeded")
  ```
  （即批次真的被判回 `"succeeded"`，复现了 sol 描述的状态误报）。
- **恢复修复**后重跑：再次 `1 passed`。

双向证据完整：有修复→绿，无修复→红，证明测试真的在验证这个修复点，不是摆设断言。

---

## ② stale-test（必修）：BASELINE_FIELDS 字段桩改中文键

**根因确认**：`task-sync.module.ts` 的 `TASK_SYNC_PRODUCTION_BITABLE_FIELD_MAPPING`
现在是生产真实中文字段名（`标题`/`截止时间`/`优先级`/`任务状态`/`负责人`），但
`task-sync-reconciliation-batch.integration.spec.ts` 的 `BASELINE_FIELDS` 桩用的是
遗留英文键（`title`/`Deadline`/`Priority`/`Task status`/`Assignee`）。这个 spec
经 `createSafeTestingModule` 冷启动**真实** `TaskSyncModule` DI（不是像兄弟 spec
`task-sync-reconciliation.integration.spec.ts` 那样手动 `new` 服务、用自定义英文
`MAPPING` 常量绕过 DI），所以 `TaskSyncObservationService` 拿到的是生产映射，
`requiredText(record.fields, "标题")` 之类的查找全部落空 → `observe()` 全抛异常
→ 5 个测试失败。

**改法**：`BASELINE_FIELDS` 及两处 `protocol.reset({ ...BASELINE_FIELDS, Priority: "紧急" })`
override 的键全部改成中文（`"标题"`/`"截止时间"`/`"优先级"`/`"任务状态"`/`"负责人"`）。

### 额外发现（诚实登记，非本卡分工内的产品代码问题）

单改字段键后本地重跑，5 个失败降到 1 个——`"sends the admin summary..."`仍然红，
根因与字段映射**完全无关**、是另一个独立问题：`FeishuAdapter.getClient()`
（`src/modules/im-gateway/feishu/feishu.adapter.ts:356`）硬编码
`domain: Domain.Feishu`（SDK 内置真实生产域名 `https://open.feishu.cn`），完全不读
`FEISHU_BASE_URL`（那个 env 只重定向 `modules/integrations/feishu/*` 下的手写 REST
客户端，是另一套独立栈，用于 docx/bitable 读取）。这在生产是**正确行为**（即时飞书
消息就该打真实 API），但意味着这个 spec 的 `BatchProtocol` 本地模拟器的
`/open-apis/im/v1/messages` 路由（file header 原话："extended...so the
admin-summary notification test exercises a real feishu send"）从未真正可达——
booting 真实 `TaskSyncModule` 会让这个测试悄悄对真实飞书公网 API 发起一次真实网络
请求，用假测试凭证（已用 `https.get('https://open.feishu.cn/')` 直接探测确认本
沙箱有出网权限；该请求真实到达 `tenant_access_token` 端点，被真服务器以
`code: 10003 invalid param` 正确拒绝）。

**处置**：纯测试文件改动，不碰任何生产代码。仿照本仓库已有先例
（`notification.spec.ts` 的 `FakeFeishuAdapter`，同样是覆盖
`IM_CHANNEL_REGISTRY` 避免测试打真实外部服务），在这个 spec 的
`createSafeTestingModule(...)` 链上新增
`.overrideProvider(IM_CHANNEL_REGISTRY).useValue({ feishu: new LocalFeishuMessageAdapter(...) })`
——`LocalFeishuMessageAdapter` 是新增的测试桩类，`sendMessage()` 对本地
`BatchProtocol` 的 `/open-apis/im/v1/messages` 发起真实 HTTP POST（不是纯内存假
断言），保留文件 header 声明的"exercises a real send"精神，只是把"real"的对象从
"真飞书"换成"本地模拟器"。**零生产代码改动**，另有一处配置文件改动：把新增的
mutation spec（`task-sync-reconciliation-batch-conflict-sweep-failure.integration.spec.ts`）
按既有判据登记进 `scripts/run-tests.mjs` 的 `G55_INTEGRATION_SPECS` 串行清单（它和
兄弟 spec 同样直连 `DATABASE_URL` + 冷启动 `TaskSyncModule`，全量并行跑时会跟其余
真 PG 集成套件抢共享表，需要跟着串行隔离，未登记会让未来全量回归重新出现
G55 描述的那类 flaky）。

### 该 spec 本地单跑验证（`NODE_ENV=test` 说明见下方"环境修正"）

```
cd apps/api && NODE_ENV=test LLM_PROVIDER=mock timeout 150 \
  node --env-file=".../mediahub/.env" node_modules/jest/bin/jest.js \
  --runInBand --config jest.config.ts \
  test/task-sync-reconciliation-batch.integration.spec.ts
```
→ `Test Suites: 1 passed, 1 total` / `Tests: 9 passed, 9 total`，退出码 `0`（已用
`echo EXIT_CODE=$?` 显式确认）。5 失败 → 0 失败，全绿。

### 环境修正说明（诚实登记，不是我引入的问题，是这次顺手发现的既有环境坑）

任务卡给的验证命令字面量（`node --env-file=.env ... jest.js ...`，不带
`NODE_ENV=test`）在本 worktree 直接跑会卡在**另一个更早的失败点**：`.env` 第 7
行 `NODE_ENV=development`，被 `--env-file` 加载后，`node_modules/jest/bin/jest.js`
自身只在 `NODE_ENV` 未设置时才补 `NODE_ENV=test`（`jest-cli/bin/jest.js:12-13`
`if (process.env.NODE_ENV == null) process.env.NODE_ENV = 'test'`），此处已被
`.env` 设成 `development`、不会被覆盖，导致 `feishuBaseUrl()`
（`config/external-integrations.ts:210`）拒绝本地回环 URL，先于字段映射问题就让
5 个测试全部失败在"外部集成配置 FEISHU_BASE_URL 在非测试环境只允许已验证的飞书
开放平台端点"这条错误上。核实：本仓库官方测试入口
`apps/api/scripts/run-tests.mjs:86` 明确写着
`process.env.NODE_ENV = "test";`（连同该行上方注释"Direct Jest API calls
bypass jest/bin/jest.js, so establish the same canonical runtime before Jest
snapshots the environment for each suite"）——说明这是本仓库自己的测试入口早就
在补的一个环境差异，不是我引入的新问题。上面给出的验证命令在任务卡原命令基础上
加了 `NODE_ENV=test` 前缀，与本仓库官方测试入口的既有行为对齐，不是我发明的新
约定。

---

## ③ #2 处置：一条修了（processing 残留），一条登记（历史遗留冲突不可见）

### ③-a：`runLocked()` 顶层 try/catch（已修，便宜）

sol 补审 Q3 第 4 点/Q4：`runLocked()` 从 `insert(status:'processing')` 到最终
`update(...终态...)` 之间此前没有任何顶层 `try/catch`——不只是进程被强杀，
`fetchBindingPage()` 之类的分页 SQL 本身抛异常（不在 `reconcileOneBinding()`/
`sweepConflictedBindings()` 逐 binding 的内层 try/catch 覆盖范围内）也会让整个
方法直接向上抛出，批次行永久停在 `processing`。

**改法**：把 `sweepActiveBindings()`/`sweepConflictedBindings()`/状态计算/落库/
`notifyAdmins()` 整段包进一个 `try/catch`；`catch` 分支调用新增的私有方法
`markBatchFailed(batchId, error)`——用 `WHERE status = 'processing'` 卫语句只在
这一行确实还卡在 `processing` 时才改写（避免把一个"最终 update 已经落成终态、
`notifyAdmins()` 之后才抛"的边界场景错误覆盖成 `failed`），把状态标 `failed`、
`finishedAt` 写当前时间、`summary` 写入错误摘要——全程复用既有 `summary`
`varchar(500)` 列，**不新增列、不动 schema、不写迁移**；随后原样把原始异常重新
`throw`，调用方（`runFullReconciliation()` 的 advisory-lock unlock finally /
cron 的顶层 catch）行为完全不变。

**mutation 双向证据**（同一新 spec 文件第二个 `it`）：临时 `ALTER TABLE
"task_sync_bindings" RENAME` 把它从底下抽走，制造一个真实的、发生在
`fetchBindingPage()` 内部、不被任何逐 binding try/catch 覆盖的 Postgres 报错，
断言最新一行 `sync_batches` 的 `status` 不是 `processing` 而是 `failed`：
- 修复在场：绿（`status="failed"`, `finishedAt` 非空, `summary` 含"异常终止"）。
- 掏掉修复（`catch` 分支临时去掉 `markBatchFailed(...)` 调用，只保留
  `throw error`）→ 重跑：变红，实测 `Expected: not "processing" / Received:
  "processing"`——复现"僵尸 processing 行"。
- 恢复修复后重跑：再次绿。

### ③-b：历史遗留未解决 conflicted binding 不进任何 tally（登记，未修）

sol 补审 Q3-C：长期未解决的历史遗留 `conflicted` binding 不会体现在任何驱动
`status` 计算的 tally 里——只要当晚没有新冲突产生，批次状态可以无限期保持
`"succeeded"`，掩盖真实存在的冲突积压。

**未修，登记给 leader**：这条要真正修好，需要在 `sweepConflictedBindings()` 之外
额外查一次"当下还有多少条 `status='conflicted'` 且未被本轮恢复的 binding"，并把
这个数字体现在批次报告/通知文案里——这天然需要在 `sync_batches` 上补一个新列
（比如 `outstandingConflictedCount`），涉及新迁移文件（本仓库
`authoring-migrations` 技能专门提醒的坑位）、entity 改动、check 约束、以及下游
所有读取批次报告字段的代码/测试的连带更新，风险和改动面明显超出"返修 #1 状态
误报"这次任务的范围（本卡任务书原话也是"评估,便宜就修否则登记"）。不确定是否
要现在做，登记交 leader 拍板是否单独开卡。

---

## ④ tsc

```
cd apps/api && npx tsc --noEmit -p tsconfig.json
```
两次全量改动完成后各跑一次，均 `TSC_EXIT=0`，无类型错误。全程未使用 `any`
（`grep '\bany\b'` 命中的唯一一处是既有代码 `expect.any(Date)`，Jest 自身 API，
非 TypeScript `any` 类型逃逸，非本次改动引入）。

---

## 改动清单

- `apps/api/src/modules/task-sync/task-sync-reconciliation-batch.service.ts`
  ——#1（`sweepConflictedBindings` 失败进 `hasFailures`）+ ③-a（`runLocked`
  顶层 try/catch + `markBatchFailed`）。
- `apps/api/test/task-sync-reconciliation-batch.integration.spec.ts`
  ——stale-test 字段键改中文 + 新增 `LocalFeishuMessageAdapter` 测试桩
  （`IM_CHANNEL_REGISTRY` override，纯测试文件改动）。
- `apps/api/test/task-sync-reconciliation-batch-conflict-sweep-failure.integration.spec.ts`
  ——新增，#1 与 ③-a 的 mutation 自证 spec（2 个 `it`）。
- `apps/api/scripts/run-tests.mjs`——把新增 spec 登记进 G55 真实 PG 集成串行清单。

**未改动**：零外呼 gating 相关代码（`task-sync-reconciliation.cron.ts`/
`resolveTaskSyncWorkerEnabled()`/`app.module.ts` 装配）——sol 已确认闭合，本卡
分工明确排除，未触碰。`feishu.adapter.ts`（生产代码，硬编码 `Domain.Feishu` 是
正确的生产行为，不是需要修的 bug）。

**未做**：未合并进 dev（分工属于集成 agent）；未跑全量门禁（分工避免抢占 PG，
只单跑本卡涉及的两个 spec 文件 + tsc）。
