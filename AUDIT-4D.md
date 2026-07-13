# Task 4D 最终独立对抗审计

- 审计结论：**PASS**
- 审计对象：`feature/system-agent-task4d-outbox-worker@b2d2463`
- 基线：`dev@b7e1a07`
- 审计日期：2026-07-13
- 审计边界：Task 4D Durable Outbox Worker 基础设施/内核；不包含真实飞书租户写入验收，也不允许在 Task 4F 前挂载生产 executor。

## 1. 独立复跑证据

### 1.1 后端 exact gates

```powershell
node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --root "E:\Agent program\CMC_ERP\wt\system-agent-task4d" --mod "(task-sync-(reconciliation-persistence|state-machine|outbox-policy|outbox-store|outbox-worker|outbox-migration|snapshot-identity-migration)|external-integrations)\.spec\.ts$" --expect 405 --regress-min 1478
```

- ESLint：exit 0
- TypeScript `tsc --noEmit`：exit 0
- 锚定：`Tests: 405 passed, 405 total`
- 全量回归：`Tests: 1478 passed, 1478 total`
- failed/skipped：`0/0`

```text
GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\wt\\system-agent-task4d","steps":[{"name":"lint(api)","pass":true,"key":"exit=0"},{"name":"tsc --noEmit","pass":true,"key":"exit=0"},{"name":"锚定 (task-sync-(reconciliation-persistence|state-machine|outbox-policy|outbox-store|outbox-worker|outbox-migration|snapshot-identity-migration)|external-integrations)\\.spec\\.ts$ (≥405)","pass":true,"key":"Tests:       405 passed, 405 total"},{"name":"全量回归(≥1478)","pass":true,"key":"Tests:       1478 passed, 1478 total"}]}
```

### 1.2 TaskSync schema parity

直接运行未预载环境的 package script 会明确拒绝缺失的 `DATABASE_URL`；审计随后使用项目既有 `load-env` 入口复跑同一脚本：

```powershell
node -r ./apps/api/dist/load-env.js ./apps/api/node_modules/ts-node/dist/bin.js --transpileOnly apps/api/scripts/verify-task-sync-schema.ts
```

```text
TASK_SYNC_SCHEMA_PARITY_RESULT_JSON:{"pass":true,"allUpQueries":90,"allDownQueries":90,"taskSyncQueries":[]}
```

### 1.3 真实临时 PostgreSQL 迁移真验

```powershell
node "E:\Agent program\CMC_ERP\scripts\verify-migration.mjs" --root "E:\Agent program\CMC_ERP\wt\system-agent-task4d" --reverts 1
```

沙箱内首次执行因无 Docker named-pipe 权限在容器启动前失败；按审计流程在获准的沙箱外重跑，真实临时 PostgreSQL 完成 27 个迁移 full up → revert×1 → re-up，并清理容器。

```text
MIGVERIFY_RESULT_JSON:{"pass":true,"reverts":1,"steps":[{"name":"起临时PG(mediahub-migverify-16660 @5437)","pass":true,"key":"exit=0"},{"name":"等待PG就绪","pass":true,"key":"pg_isready ×2 连续通过"},{"name":"migration:run(空库全量up)","pass":true,"key":"exit=0"},{"name":"typeorm_migrations 落库证据","pass":true,"key":"临时库已执行迁移数=27"},{"name":"migration:revert #1/1","pass":true,"key":"exit=0"},{"name":"migration:run(re-up)","pass":true,"key":"exit=0"}]}
```

### 1.4 编译产物真实启动

```powershell
pnpm --filter api build
```

结果：`tsc -p tsconfig.json` exit 0。随后以 Node 子进程启动 `apps/api/dist/main.js`，轮询真实 HTTP 服务，最后终止子进程；临时审计启动脚本已删除，未进入提交。

```text
HEALTH_STATUS=200 BODY={"status":"ok"}
NEST_STARTUP_LOG=present
```

## 2. 对抗性专项检查

- [x] **职责边界**：相对 `b7e1a07` 的 24 个文件均位于 Outbox worker、typed worker config、TaskSync 实体/迁移及真实集成测试范围；无 AppModule 越权挂载。
- [x] **唯一事实源**：PostgreSQL 持久化 attempt、due time、lease、终态；BullMQ 仅 wake/delay，job options 无业务 `attempts/backoff`。
- [x] **四次尝试**：策略与 SQL/约束共同限定 attempt 1–4；固定延迟为 `60/300/1800`，第四次失败终态且 attempt 5 由契约及数据库拒绝。
- [x] **exact-attempt CAS**：claim 原子谓词包含 `attempts = expectedAttempt - 1`；stale/duplicate/future/early delivery 不消费 attempt。
- [x] **UUID fencing / owner-CAS**：每次 Worker claim 使用新 `randomUUID()`；success/failure settlement 同时匹配 id、processing、attempt、claimedBy，旧 owner 结果返回 null。
- [x] **PostgreSQL clock**：claim、lease、due、retry timestamp、recovery 和 settlement 均使用 `clock_timestamp()`；队列 timestamp/delay 来自 store 返回的数据库时间。
- [x] **恢复上限**：单 tick 的 lease recovery 与可调度 wakeup 共用 1000 上限；真实 1001 backlog 用例证明 1000 恢复/排队、1 条仍 processing。
- [x] **timeout/abort race**：执行超时早于 lease 至少 15 秒；同步 abort resolve 反例最终仍写 `execution_timeout`，不能误结算成功。
- [x] **双 Worker 真竞争**：两个独立 Nest context、两个真实 Bull Worker 同时 active 两个不同 transport job，PostgreSQL 仅一个 claim，真实本地 HTTP 调用及 provider effect 均为 1。
- [x] **crash-after-effect 幂等**：独立子进程在 socket success 后被 `SIGKILL`，租约恢复后使用相同 provider idempotency key 重送；两次 HTTP 请求、一次 provider side effect，最终 receipt 稳定。
- [x] **真实依赖**：Worker 验收创建独立 PostgreSQL 数据库并执行完整迁移，使用真实 Redis/BullMQ 与 `node:http` socket；无 `ioredis-mock`、queue stub、executor Jest mock 或 direct-process-only 假验收。
- [x] **迁移谱系**：`178329` 恢复首次发布时的单列 snapshot FK、旧 receipt CHECK、无 identity index；新 `178332` 锁表、以 SQLSTATE 23514 对 binding/generation 脏数据 fail-closed，再建立 identity unique index/composite FK 和 strict receipt CHECK。
- [x] **迁移 rollback/down/re-up**：真实 PostgreSQL spec 验证 binding/generation 两类脏数据均无部分 DDL，`down()` 恢复历史 FK/索引/receipt 语义，再 `up()` 可确定性升级；临时库全链也通过 revert/re-up。
- [x] **实体登记/一致性**：`SyncOutbox` 已在 `ALL_ENTITIES`，实体元数据与迁移通过 schema parity，`taskSyncQueries=[]`。
- [x] **生产 executor 未挂载**：生产源码只有动态 `TaskSyncWorkerModule.register()` 定义，无 `AppModule` 导入；显式 executor provider 是注册硬条件，Task 4F 前生产执行保持 inactive。
- [x] **残留与类型**：`git diff --check` 通过；新增实现无 TypeScript `any`、SKIP、TODO/FIXME、mock 库或占位 executor。新增 `process.env` 仅位于 typed config resolver 默认入口及测试/子进程支撑代码。
- [x] **文档诚实性**：总纲、任务卡、系统设计、契约矩阵、总计划、4D 计划及 `EXT-VERIFY-feishu.md` 均登记 `405/405`、`1478/1478`、27 migrations、schema parity，并明确本地 socket 不是飞书租户验收。

## 3. Findings

### Critical

- 无。

### Important

- 无。

### Minor

- `pnpm --filter api verify:task-sync-schema` 不会自行加载根 `.env`，在未预载 shell 环境中会因缺少 `DATABASE_URL` fail-closed；本次使用项目已有 `apps/api/dist/load-env.js` 后 parity 通过。这不影响运行时或本卡正确性，但建议后续把 package script 与文档命令统一成自带 env loader 的单一入口，避免接力者误判。

## 4. 结论

Task 4D 在审计范围内无未关闭 Critical/Important，**PASS**。它完成的是 durable Outbox worker 基础设施/内核：真实 PostgreSQL、Redis/BullMQ 与本地 HTTP socket 已证明并发、重试、围栏、恢复、崩溃幂等和关闭行为。它没有完成或冒充真实飞书写 API 验收；生产 Outbox executor 仍应保持未挂载，直至 Task 4F 提供并验收真实 Feishu adapter、runtime DTO、producer/finalization 与真实租户探针。
