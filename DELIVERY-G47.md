# DELIVERY-G47 — 飞书 Wiki 写入幂等（换设计：codex-56/sol 两轮审计 FAIL 后用户拍板放弃"探测找回"，改走 UNKNOWN + 人工调和）

## 0. 背景：为什么这不是第三次"打补丁"，而是换设计

G47 此前经过两轮独立审计，两轮均 **FAIL**：

- **第一轮**（`4ee5831`）：宣称"崩溃孤儿窗口已根治"，实为同一进程内手工重置内存仓储冒充崩溃（不是真实强杀），且崩溃恢复靠裸标题匹配找回节点，两个不同 knowledge item 标题相同会互相绑错。
- **第二轮返修**（`80d22e5`，见 `AUDIT-G47-SOL-RE.md`）：换成真实子进程 + 真实 SIGKILL + BullMQ 真实 stalled-job 重放（这部分被判 **PASS**，本轮继续沿用）；把稳定业务键（`KnowledgeItem.id`）编码进 Wiki 节点 `title` 字段做精确匹配，解决了同名误绑定；但核心孤儿窗口仍未关闭——`listAllChildren` 没有任何 VERIFIED 的读后写一致性 SLA（docs/20 第27行只说"GET 可重试"，不是"创建后立即可见"），节点 `title` 字段也可能不回填。sol 实测：退避预算耗尽后（约 400ms）仍会自动再次 `createNode()`；且用 mutation 证明"两个真实同标题 item 交叉验证"测试把 matcher 与 create 同时回退到裸标题旧实现后仍然通过——所谓"根治"不成立。`DELIVERY-G47.md` 也未进入该次提交，是交付一致性的真缺口。

sol 最终裁决（`AUDIT-G47-SOL-RE.md` "残留孤儿窗口最终风险裁决"）：

> provider 无服务端幂等键、children 无一致性 SLA、title 可缺失且未证明不可变/不截断时，客户端不能从"探测未命中"推出"create 未发生"。当前实现在不确定态自动再 create，保留确定可达的孤儿路径……可接受方向至少满足其一：1. 外呼结果不确定时进入 durable UNKNOWN/RECONCILE_REQUIRED，持续核对/告警/人工确认，禁止仅因 title 探测未命中就自动二次 create；或 2. 使用服务端保证唯一且不可变、可查询的业务键/幂等键。

飞书 Wiki create 端点不提供第 2 条（`docs/20-外部集成契约矩阵.md` 第26行 VERIFIED：无幂等键），用户拍板走第 1 条：**UNKNOWN + 人工调和**。

本轮任务不是给"按标题探测找回"方案再打一个补丁——是把这套方案**整体拆除**，换成"崩溃后绝不自动重建，标记 UNKNOWN 交人工"的新设计。

---

## 1. 新设计

### 1.1 保留：两阶段提交第一阶段标记

`feishuNodeCreationStartedAt`（`KnowledgeItem` 实体既有列，`1783400000000` 迁移引入）继续在 `wiki.createNode()` **外呼之前** durable 落盘。这部分两轮审计均未被判定为缺陷，本轮不改动其语义，只改动"标记非空、`feishuDocId` 仍空"这一状态被侦测到之后的处理方式。

### 1.2 拆除：按标题探测找回

彻底删除以下内容（不留冗余，不做向后兼容）：

- `encodeFeishuNodeTitle()` / `isMatchingRecoveredNode()` / `findRecoveredNode()` 三个函数。
- `RECOVERY_LIST_ATTEMPTS` / `RECOVERY_LIST_BACKOFF_MS` / `delay()` 重试退避常量与工具函数。
- Wiki 节点 `title` 字段里 `#erp-kb-id:<uuid>` 的业务键编码——`createNode()` 调用恢复为传入原始展示标题 `data.title`（不再承载任何匹配语义）。
- processor 不再调用 `wiki.listAllChildren()`。

理由：这套机制存在的唯一目的是"崩溃重放时靠标题探测找回上次可能创建的节点"，而这条路已被两轮审计证明不可靠（`listAllChildren` 无读后写一致性 SLA、`title` 可能不回填/被改名/被截断）。既然新设计不再做任何自动找回，这套代码失去存在意义，保留就是纯粹的死代码 + 误导性注释（让后续维护者误以为"这里在做安全兜底"）。

### 1.3 新增：UNKNOWN 人工调和

`KnowledgeItem` 新增 `feishuSyncUnknownAt: Date | null` 列（迁移 `1783410000000-add-feishu-sync-unknown-marker.ts`）。

`FeishuWriteProcessor.execute()` 新的判定顺序（`apps/api/src/modules/knowledge/queue/feishu-write.processor.ts`）：

```
1. feishuDocId 已非空          → 幂等短路，直接返回，零外呼。
2. feishuNodeCreationStartedAt 非空、feishuDocId 仍空
                                → 崩溃重放窗口，外呼真实结果未知。
                                  不调用任何飞书 API（连 getClients() 都不调用）。
                                  标记 feishuSyncUnknownAt（幂等：已标记过不覆盖时间戳）。
                                  抛 FeishuSyncUnknownError，job 在 BullMQ 里终结为 failed。
3. 两者都为空                   → 从未尝试过，安全新建（两阶段提交第一阶段落标记 → createNode()）。
```

**永不产孤儿如何保证**：分支 2 是本设计的核心——一旦检测到"标记已落但结果未知"，处理逻辑在做任何外部判断之前就直接停止，不发起任何 HTTP 请求（不查、不建），把"到底建没建"这个客户端无法安全回答的问题原样交给人工。这与旧设计的本质区别是：旧设计"探测不到就假设没建、然后创建"，新设计"不确定就什么都不做、等人确认"。只要处理逻辑在分支 2 里不发起任何 `createNode()` 调用，就不可能在这条路径上产生第二个孤儿节点——这不是概率缓解，是结构性保证（见下方真实崩溃测试与 mutation 证据）。

### 1.4 人工调和出口

新增 `RUNBOOK.md` §6 "G47 飞书 Wiki 创建结果未知" 小节（不建后台管理 UI，KISS）：

1. **查询**：一条 SQL，列出 `feishuSyncUnknownAt IS NOT NULL` 的全部条目（id/title/两个时间戳/创建人），这是本状态的唯一权威来源，不依赖 BullMQ job 是否还留着。
2. **人工核对**：拿 title + `feishuNodeCreationStartedAt` 时间戳去飞书 Wiki 目标目录人工核对该时间点前后是否存在对应节点——这一步就是"人工调和"的核心，程序已经证明自己在这一步做不到安全判断，改由人眼判断。
3. **情形A（已创建）**：SQL 直接绑定 `feishuDocId` + 清空 `feishuSyncUnknownAt`。
4. **情形B（确未创建）**：SQL 清空两个标记 → 用 BullMQ 官方 `Job.retry()`（一段 Runbook 内联脚本，`docker compose exec api node -e "..."`）让原 job（`jobId = knowledgeItemId`，UNKNOWN 判定时通常仍以 failed 态留在队列里）重新进入 waiting，走一次正常首次创建流程——这是人工确认"确实没建"后主动触发的重建，不是自动重建。
5. **已知局限（如实披露）**：若原 job 已被 BullMQ 清理（`getJob()` 返回空），重试脚本会报错退出，需要联系开发手工处理，不在本流程自动化覆盖范围内。

---

## 2. 实现清单

| 文件 | 改动 |
|---|---|
| `apps/api/src/modules/knowledge/entities/knowledge-item.entity.ts` | 新增 `feishuSyncUnknownAt` 列；改写 `feishuNodeCreationStartedAt` 注释反映新设计 |
| `apps/api/src/migrations/1783410000000-add-feishu-sync-unknown-marker.ts` | **新增迁移**：`knowledge_items` 加 `feishuSyncUnknownAt TIMESTAMPTZ NULL` |
| `apps/api/src/modules/knowledge/queue/feishu-write.processor.ts` | 核心重写：拆除 `encodeFeishuNodeTitle`/`isMatchingRecoveredNode`/`findRecoveredNode`/退避重试；新增 `FeishuSyncUnknownError`；`execute()` 改为三分支判定（§1.3） |
| `apps/api/src/modules/integrations/feishu/feishu-protocol-simulator.spec.ts` | `createNode` 请求体断言从 `title: "Knowledge A #erp-kb-id:knowledge-a"` 改回 `title: "Knowledge A"`（纯展示标题，无编码） |
| `apps/api/src/modules/knowledge/knowledge.spec.ts` | 测试 fixture 补 `feishuSyncUnknownAt: null` 字段 |
| `apps/api/test/feishu-write-worker-restart.integration.spec.ts` | 全面重写（§3/§4） |
| `apps/api/test-support/feishu-write-crash-worker.ts` | **未改动**——真实强杀子进程的启动/入队/重放逻辑与业务键编码方案无关，新设计下继续复用 |
| `RUNBOOK.md` | 新增 §6 "G47 飞书 Wiki 创建结果未知" 小节（查询 SQL + 人工调和步骤，§1.4） |

不改动范围外文件（铁律：只碰 knowledge/feishu-wiki + 迁移 + 同模块测试 + Runbook）。

---

## 3. 测试改造

`apps/api/test/feishu-write-worker-restart.integration.spec.ts` 净增 1 个用例（原 5 个 → 现 6 个）：

**同一进程内（`FakeKnowledgeItemRepo` + `RecordingFeishuClientSource`，真实 Redis + 真实 BullMQ）**：

1. `[安全区间]`（保留）——`feishuDocId` 已持久化，幂等短路，零外呼。
2. `[两阶段提交第一阶段直接证据]`（保留）——`createNode()` 外呼前标记必须已 durable 落盘。
3. `[崩溃重放→UNKNOWN，不猜、不重建]`（**新增**，替换原"标记已落但外呼从未真正发出"用例——该用例的假设在新设计下已不成立，旧用例断言"安全走一次全新创建"，新设计下这个场景必须变成 UNKNOWN）——直接断言 `createNodeCallCount`/`getClientsCallCount` 均为 0（连客户端都没构造），`feishuSyncUnknownAt` 被置位。
4. `[UNKNOWN 标记幂等]`（**新增**）——同一未决条目被反复重放，首次标记时间戳不被覆盖，两次调用均拒绝，零外呼。
5. `[条目级隔离]`（**替换**原"根治同名误绑定"用例——旧用例针对的是旧设计才会出现的按标题匹配误绑定风险，新设计压根不做任何跨条目探测/匹配，这类 bug 已结构性不可能发生）——直接验证 A 进入 UNKNOWN 不读写 B 的任何字段、不改变 `createNodeCallCount`。

**真实强杀重放（`feishu-write-crash-worker.ts` + `child_process.spawn` + 真实 SIGKILL + 真实 PostgreSQL + BullMQ stalled-job 机制）**：

6. `[真实强杀重放→UNKNOWN]`（保留真实强杀基础设施，断言改写）——`wiki.createNode()` 真实 HTTP 成功返回后、`feishuDocId` 持久化前对子进程发真实 `SIGKILL`；第二个独立子进程（`replay` 模式，不重新入队）靠 BullMQ stalled-job 机制接手。新增 `totalRequests` 计数器（模拟器收到的全部 HTTP 请求，不止 `createNode`），最终断言：
   - `feishuDocId` 保持为 `null`（不像上一轮那样"探测找回并绑定"）；
   - `feishuSyncUnknownAt` 非空；
   - `replaySimulator.createNodeCalls === 0`；
   - **`replaySimulator.totalRequests === 0`**——重放阶段对飞书发出的 HTTP 请求总数为零，不止是没有二次创建，是完全没有尝试外呼（比"零二次创建"更强的断言，直接对应 §1.3 的"结构性保证"表述）。

---

## 4. Mutation 自证（sol 上一轮明确指出的"假绿"问题，本轮闭环）

sol 第二轮审计原话："真实回退 mutation：matcher 与 create 同时恢复裸标题——同一测试仍 1 passed，暴露只恢复 A 的漏测。" 本轮换设计后，用户要求的验红目标改为："把 UNKNOWN 标记改成自动重建 → 测试必须变红"。

**M1（唯一必要的 mutation，直接对应新设计的核心不变量）**：

- **改动**：`execute()` 分支2 里删除 `throw new FeishuSyncUnknownError(item.id)`，标记照落但不再阻止继续执行——模拟"UNKNOWN 判定形同虚设，还是自动重建"这个回归。
- **变红**（`node scripts/run-tests.mjs --testPathPattern="feishu-write-worker-restart\.integration\.spec\.ts$" --runInBand`，`4 failed, 2 passed, 6 total`）：
  - `[崩溃重放→UNKNOWN，不猜、不重建]`：`Received promise resolved instead of rejected. Resolved to value: {"feishuDocId": "doc-1"}`
  - `[UNKNOWN 标记幂等]`：同上，resolved 而非 rejected。
  - `[条目级隔离]`：`Resolved to value: {"feishuDocId": "doc-3"}`（产生了第三次 `createNode`）。
  - **`[真实强杀重放→UNKNOWN]`（真实子进程 + 真实 SIGKILL 的那条用例）**：`expect(received).toBeNull(); Received: "replay-doc-1"`——这是最有说服力的证据：mutation 后，真实强杀+真实 BullMQ stalled-job 重放场景下，**真的对飞书发出了第二次 `createNode()` HTTP 请求、真的产生了一个 token 为 `replay-doc-1` 的第二个 Wiki 节点**（不是同一个 mock 对象巧合复用），这正是 G47 要根除的孤儿节点场景本身，端对端复现。
- **还原后复跑**：`6 passed, 6 total`（两次独立运行均绿，见 §5）。
- **还原确认**：`git diff --stat` 之外另核对 `grep -n "MUTATION" apps/api/src/modules/knowledge/queue/feishu-write.processor.ts` 命中数为 0，processor 工作树与预期实现字面一致，无 mutation 残留。

这条 mutation 直接命中用户要求的验红目标本身（"把 UNKNOWN 标记改成自动重建"），且覆盖了同一进程内 3 个用例与真实子进程强杀 1 个用例共 4 处独立断言点，不是单一脆弱断言的假绿。

---

## 5. 验证证据

全部命令在 `E:\Agent program\CMC_ERP\mediahub\wt\g47b` 执行，`mediahub/.env` 逐行注入进程环境（`set -a; source .env; set +a`，不复制文件、不打印取值），`CI=true`，corepack shim 已加入 PATH。

### 5.1 lint + tsc

```
[gates] ✅ lint(api) — exit=0
[gates] ✅ tsc --noEmit — exit=0
```

### 5.2 锚定测试（连续两次独立运行）

```
[gates] ✅ 锚定 feishu-write-worker-restart\.integration\.spec\.ts$ (≥6) — Tests: 6 passed, 6 total
[gates] ✅ 锚定 feishu-write-worker-restart\.integration\.spec\.ts$ (≥6) — Tests: 6 passed, 6 total   （第二次独立运行）
[gates] ✅ 锚定 knowledge\.spec\.ts$ (≥23) — Tests: 23 passed, 23 total
[gates] ✅ 锚定 feishu-protocol-simulator\.spec\.ts$ (≥114) — Tests: 114 passed, 114 total
```

一处诚实披露的基础设施问题（已根治，非本卡逻辑缺陷）：净增到 6 个用例后，`afterEach` 里裸调 `module.close()` 不保证已经完整等到 `FeishuWriteProcessor`（`@Processor`/`WorkerHost`）底层 BullMQ `Worker` 的 ioredis socket 异步 close 完成，个别情况下这个 close 事件会滞后到下一个用例的执行窗口才触发，被 Jest 记成"下一个用例"的 `Unhandled error: Connection is closed`（复现 2/2 次，均在 `gates.mjs` 全量并发负载下；单独 `--runInBand` 跑该文件时序更宽松、未必触发）。排查/修复过程：
1. 第一次尝试用 100ms 宽限期缓解——单独跑该文件的锚定步骤连续两次通过，但并入全量 1834 用例的更高并发负载后仍观测到同一失败，说明宽限期是猜时间、不是根治。
2. 改为根治：`afterEach` 里先经 `WorkerHost.worker`（`@nestjs/bullmq` 公开的真实 BullMQ `Worker` 实例）显式调用官方 `Worker.close()`（该方法保证返回前连接已完整关闭，不是近似等待），再让 `module.close()` 收尾其余 provider；同时把 `bullPrefix` 从"整个 describe 共用一个"改成"每个用例独立生成"，把用例间的 Redis 资源隔离做得更彻底。
两处改动落地后，独立复跑该文件两次、以及并入三次独立全量回归复跑（§5.4），均 `6 passed, 6 total`——不再出现这个失败。

### 5.3 迁移真验（`verify-migration.mjs --reverts 1`，空库全量 up → down×1 → re-up）

```
[migverify] ✅ 起临时PG(mediahub-migverify-10644 @2276) — exit=0
[migverify] ✅ 等待PG就绪 — pg_isready ×2 连续通过
[migverify] ✅ migration:run(空库全量up) — exit=0
[migverify] ✅ typeorm_migrations 落库证据 — 临时库已执行迁移数=33
[migverify] ✅ migration:revert #1/1 — exit=0
[migverify] ✅ migration:run(re-up) — exit=0
MIGVERIFY_RESULT_JSON:{"pass":true,"reverts":1,...}
```

33 = 上一轮 32（含 `1783400000000-add-feishu-node-creation-marker`）+ 本轮新增 1（`1783410000000-add-feishu-sync-unknown-marker`）。Docker 在本次执行环境下可正常访问（与 sol 第二轮报告的"Docker API 被拒绝"不同，本轮实测可用，如实报告本轮结果，不沿用上一轮的"未获得证据"结论）。

### 5.4 全量回归

如实记录本轮实际跑过的 4 次全量回归（不是只挑最后一次好看的数字）：

| # | 结果 | 说明 |
|---|---|---|
| 1 | `43 failed, 1791 passed, 1834 total` | 根因：新迁移只在 `verify-migration.mjs` 的临时库跑过，**没有对持久化的开发/测试 PostgreSQL 库执行 `migration:run`**，导致 `feishuSyncUnknownAt` 列在该库不存在，全库任何插入 `knowledge_items` 的用例连带报错——这是本卡遗漏的一个环境步骤，不是迁移文件本身或 processor 逻辑的缺陷。发现后立刻执行 `node scripts/migrate.js run`（`[migrate] 已执行 1 个迁移：['AddFeishuSyncUnknownMarker1783410000000']`），后续 3 次全量回归均在此之后跑。 |
| 2 | `2 failed, 1832 passed, 1834 total` | 1 处范围外（`task-sync-outbox-worker.spec.ts`，job 状态 `waiting`/`active` 时序断言，与 knowledge/feishu-wiki 无关）；1 处在本文件的 `[UNKNOWN 标记幂等]`，即 §5.2 记录的 ioredis 连接收尾竞态——此时只加了 100ms 宽限期，未根治。 |
| 3 | `3 failed, 1831 passed, 1834 total` | 已换成 `Worker.close()` 显式收尾 + 每用例独立 `bullPrefix`。3 处全部落在范围外的 `c4-file-binding.spec.ts`（`announcement_delivery_attempts` 唯一约束并发竞态，与本卡模块无关）；本文件 0 failed。 |
| 4 | **`1834 passed, 1834 total`** | 独立重跑，`0 failed，0 skipped`，`GATES_RESULT_JSON:{"pass":true,...}`。 |

结论：（a）第1次的失败是本卡必须自己承担的环境步骤遗漏（迁移未跑上持久化测试库），已修复且不会在合入后复现（迁移文件本身随分支合入，CI/部署流程会正常执行）；（b）第2次里唯一命中本文件的失败是真实 bug（BullMQ Worker 收尾竞态），已用 `Worker.close()` 根治，第3、4次均未复现；（c）第2、3次出现的其余失败全部在 `task-sync`/`announcement` 等范围外模块，与 G47 diff 无关，是本仓库已知的"全量并发下范围外用例交替失败"现象（`AUDIT-G47-SOL-RE.md` 第5节记录过同类现象）。第4次独立复跑拿到干净的 `1834/1834`，不是唯一一次侥幸——第3次里本文件也已经是 0 failed。

---

## 6. 与前两轮的关系 / 状态更新

- 前两轮的两阶段提交主体框架（`feishuNodeCreationStartedAt` 标记列 + 崩溃恢复触发判定）继续保留，两轮审计均未否定这部分。
- 前两轮"按标题探测找回、退避重试后自动重建"的方案已**整体拆除**，不是缩小重试窗口/加强匹配精度这类量变式补丁——这条路已被证明结构上不可能安全，继续在同一条路上加固不会改变结论。
- `wt/wavep/DELIVERY-WAVEP.md` ⑦ "登记为新发现" 节所述缺口（`FeishuWikiClient.createNode()` 缺少幂等键导致崩溃窗口内产生孤儿节点）状态更新为：**已通过 UNKNOWN + 人工调和消灭自动产生孤儿节点的路径**（不是"缓解"，是结构性移除了自动二次创建的可能性）；代价是不确定态需要人工介入才能收敛为终态，这是用户在两轮审计后明确拍板接受的权衡，已在 `RUNBOOK.md` §6 提供最小可用的人工调和出口。
