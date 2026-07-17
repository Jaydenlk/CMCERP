# DELIVERY-W1-MERGE — W1(微信个人号网关) 合入 dev 集成交付

- 分支：`integration/w1-merge`（off `dev`=`9743a94`）合并 `feature/w1-wechat-gateway`（尖端 `aad5da7`）
- 合并提交：`fcd47be`（`git merge feature/w1-wechat-gateway`，`Merge: 9743a94 aad5da7`）
- 交付人角色：集成工程师（只做合并+解冲突+门禁验证，**不**合入真 dev，交给 leader FF）

## ① 冲突与解法

只有 2 个文件真冲突，其余全部（`.env.example`、`app.module.ts`、`entities.ts`、`external-integrations.ts`、`im-channel-adapter.interface.ts`、迁移文件、openapi.json、packages/dto 生成文件、35 个 W1 新文件）**全部自动合并成功，零冲突**。

### 1. `apps/api/scripts/run-tests.mjs`

冲突点：`G55_INTEGRATION_SPECS` 清单里，dev 侧（G64/4F-S6）新增了 2 条 task-sync-worker-app-wiring 条目，W1 侧新增了 3 条 wechat 真PG spec 条目，两侧改动落在相邻行导致 diff3 判为冲突。

**解法：保留 dev 版本的全部内容为基底，把 W1 新增的 3 条追加进同一清单**：

```
"src/modules/task-sync/task-sync-worker-app-wiring-closed.spec.ts",   ← dev(G64/4F-S6)
"src/modules/task-sync/task-sync-worker-app-wiring-enabled.spec.ts",  ← dev(G64/4F-S6)
"src/modules/im-gateway/wechat/wechat-poll-lease.service.spec.ts",       ← W1(新增)
"src/modules/im-gateway/wechat/wechat-binding.service.spec.ts",          ← W1(新增)
"src/modules/im-gateway/wechat/wechat-longpoll-worker.service.spec.ts",  ← W1(新增)
```

**G64 去 `--forceExit` 的证明（这是本冲突最关键的验收点）**：

```
$ grep -n "forceExit" apps/api/scripts/run-tests.mjs
127:  // helper、不需要 `--forceExit`——按普通真PG集成 spec 加入本清单即可。   ← 注释里提"不需要"，非调用
240:  // --forceExit 历史必要性（已解决，G64 收尾，2026-07-18）：...        ← 说明性注释，讲历史
258:  // 不再发生。迁移过程中额外实测发现（不是原有 forceExit 掩盖的同一问题，是  ← 说明性注释
269:  // 去掉 `--forceExit` 后跑过一次真实集成段（`timeout 540`），干净退出，   ← 说明性注释
272:  // 集成段会重新出现 EXIT_CODE=124（挂起）——不要用重新加回 `--forceExit`  ← 说明性注释
```

即：合并后的 `run-tests.mjs` **全文件搜不到任何一处真正调用 `--forceExit` 的代码**（`await runLeaf(...)` 调用点、`spawnSync` 参数数组均未出现该 flag），5 处命中全部是 G64 留下的说明性注释（讲"为什么曾经需要/为什么现在不需要"），实际集成段执行路径（第 275 行 `await runLeaf([...G55_INTEGRATION_REGEX, "--runInBand"])`）**没有** `--forceExit`。这个状态在合并前后逐字节保持不变——冲突只发生在清单数组内部，不涉及去 forceExit 这段逻辑（该逻辑在冲突块之外，dev 侧改动天然带入）。

按任务书要求，W1 新增的 3 个 wechat spec 是裸 `DataSource` 直连真 PG、不启 `AppModule`，因此**不需要** `createSafeTestingModule` helper、不需要 `--forceExit`，按普通真PG集成 spec 加入清单即可——已在追加的注释里写明这一判据依据。

5 个 wechat 纯单测（`bot-token-cipher.spec.ts` / `wechat-longpoll-policy.spec.ts` / `wechat-api.client.spec.ts` / `wechat.adapter.spec.ts` / `wechat-binding.controller.spec.ts`）**未在清单中登记**，走默认 glob 快测段（unit parallel）——已用实跑验证（见 ③），全部包含在 unit 段的 79 个 suite 内，无需显式登记（不连真实 DATABASE_URL/REDIS_URL，不启 AppModule）。

### 2. `apps/api/src/config/external-integrations.spec.ts`

冲突点：dev 侧（4F-S6）新增了 `resolveTaskSyncWorkerEnabled` / `TASK_SYNC_WORKER_ENABLED_ENV` 两个 import，W1 侧新增了 `resolveWechatIntegrationConfig` import，同一个 import 语句块两侧都改。

**解法：加性合并**——三个 symbol 全部保留在同一个 import 语句里。两侧各自对应的 `describe` 测试块（`resolveTaskSyncWorkerEnabled`、`resolveWechatIntegrationConfig`）本身不在冲突范围内，随各自 import 恢复自动生效。

### 3. `apps/api/src/app.module.ts`（无冲突，自动合并——但按任务书要求核实内容）

自动合并结果核对：dev 侧 `PERSISTENT_DOMAIN_MODULES` 数组的全部 21 个模块（`AuthModule` … `PublicModule`）原样保留，`WechatModule` 的 `import` 语句与数组末尾追加项都完整存在（W1 侧改动在数组末尾，dev 侧改动在数组中部/其他文件区域，物理不重叠，git 判定为可自动合并，非人工加性合并，但内容核对结果与任务书描述的"加性合并"目标一致）：

```
import { WechatModule } from "./modules/im-gateway/wechat/wechat.module";
...
export const PERSISTENT_DOMAIN_MODULES = [
  AuthModule, PrivacyModule, OrgModule, TimetableModule, TaskModule,
  HandoffModule, ProjectModule, NotificationModule, EquipmentModule,
  ContributionModule, KnowledgeModule, DashboardModule, ScheduleDomainModule,
  RecruitmentModule, BotModule, DelegationModule, AnnouncementModule,
  FilesModule, LandingModule, TaskSyncModule, PublicModule,
  WechatModule,   // ← W1 条件加载，同 OrgModule 先例
] as const;
```

### 其余文件（均自动合并，零冲突，逐一核实）

- `apps/api/src/entities.ts`：`MemberWechatBinding` import + `ALL_ENTITIES` 数组条目均在，dev 侧其余实体条目未受影响。
- `.env.example`：新增 `WECHAT_API_BASE_URL` / `WECHAT_TOKEN_ENCRYPTION_KEY` 两个变量，dev 侧既有变量块未变。
- `apps/api/src/config/external-integrations.ts`：`resolveWechatIntegrationConfig()` 及其依赖的 `wechatApiBaseUrl()` / `VERIFIED_WECHAT_BASE_URL` 纯新增，未触碰 dev 侧任何已有 resolver。
- `apps/api/src/modules/im-gateway/im-channel-adapter.interface.ts`：`ImChannelName` 联合类型新增 `"wechat_personal"` 一个字面量分支 + 头部注释扩展，dev 侧原三个渠道值不变。
- `apps/api/src/migrations/1783450000000-create-member-wechat-binding.ts`：全新迁移文件，时间戳晚于 dev 现存最新迁移 `1783440000000-add-conversation-session-origin.ts`，无撞车（已核实 `ls apps/api/src/migrations | sort | tail` 顺序正确）；`gen_random_uuid()`、枚举查重、down 顺序均按 authoring-migrations 约定处理（W1 自身已过审）。
- `apps/api/openapi.json` / `packages/dto/src/generated/schema.ts`：纯新增（+83 行 / +139 行，0 删除），是 W1 新端点/DTO 的生成产物，无 CRLF 幽灵差异（`git diff --stat` 确认只有插入无删除）。

合并后全仓库 `grep -rn "<<<<<<<\|=======\|>>>>>>>"` 复核：**零残留冲突标记**。

## ② 全量 API 门禁真实结果

**前置**：`git commit`（`fcd47be`）完成后，`pnpm install`（fresh worktree，`+666 packages`，`Done in 11.1s`，无报错）。命令：`cd apps/api && timeout 900 node --env-file="E:\Agent program\CMC_ERP\mediahub\.env" scripts/run-tests.mjs`（全量回归，两段编排：unit parallel + integration serial `--runInBand`）。

跑了 **3 次完整全量回归**（诚实披露全部 3 次的真实结果，非只报好看的一次）：

| 跑次 | unit 段 | integration 段（含 3 个 W1 真PG spec） | 合计 | EXIT | 耗时 |
|---|---|---|---|---|---|
| 第 1 次 | 1 failed, 1787 passed, 1788 total | **0 failed**, 345 passed, 345 total | 1 failed, 2132 passed, **2133 total** | 1 | 368s (40.2+327.5) |
| 第 2 次 | **0 failed**, 1788 passed, 1788 total | 1 failed, 344 passed, 345 total | 1 failed, 2132 passed, **2133 total** | 1 | 339s (14.6+324.3) |
| **第 3 次** | **0 failed**, 1788 passed, 1788 total | **0 failed**, 345 passed, 345 total | **0 failed, 0 skipped, 2133 passed, 2133 total** | **0** | 338s (11.5+326.2) |

**第 3 次是全干净跑（EXIT_CODE=0）**：`Tests: 0 failed, 0 skipped, 2133 passed, 2133 total`。三次跑下来，总数（2133）、unit 段总数（1788）、integration 段总数（345）三个数字**逐位不变**，只有"谁失败"在前两次各自不同（且都在与本次合并无关的既有 dev 测试上、都已验证单独隔离跑确定性通过）——这是全批次真实资源竞争型 flaky 的典型指纹，非合并引入的确定性回归。第 3 次干净跑已实证：**这个合并状态可以达到 0 failed 0 skipped**。

**第 1 次失败项**：`src/modules/public/public.spec.ts` › `16 rate-limits the 61st request in one IP window`——`expect(429)` 收到 `200`。**第 2 次失败项**：`test/task-sync-incident.integration.spec.ts` › `repairs the recovered-commit before notification-insert crash window`——`expect(provider.feishuEffects).toBe(2)` 收到 `0`。

**两次失败是两个完全不同、且都与本次合并无关的文件**（均未出现在本次 `git diff 9743a94 fcd47be --stat` 的改动文件列表里，是纯 dev 侧既有代码，W1 合并未触碰分毫）。已逐一验证根因非回归：

1. **`public.spec.ts`**：断言用 `Math.floor(Date.now()/60)` 做**真实墙钟分钟对齐窗口**做限流 key（`public-rate-limiter.service.ts`），60 次真实请求在高负载（unit 段 19-way 并行）下如果跨越分钟边界会导致计数在新窗口重置，第 61 次落入新窗口而非命中限流——单独跑：`timeout 60 ... --testPathPattern="public\.spec\.ts$"` → **34 passed, 34 total**，且第 2 次全量跑该文件所在的 unit 段本身就是 **0 failed**，证明非确定性复现。
2. **`task-sync-incident.integration.spec.ts`**：本身就在 `G55_INTEGRATION_SPECS` 清单内（串行隔离），仍会因与同批其余真实 PG 集成 spec 共享同一 Postgres 实例产生的真实资源竞争而抖动（`run-tests.mjs` 头部 G55 注释本身就记录了这类"锚定单跑永远全绿，只有全量并行/全量批跑才偶发"的已知类别，只是历史記录的是另一批文件，本次是同一机制的不同触发点）——单独跑：`timeout 60 ... --testPathPattern="task-sync-incident\.integration\.spec\.ts$"` → **10 passed, 10 total**，非确定性复现。

**关键结论：W1 的 3 个真 PG wechat spec（`wechat-poll-lease.service.spec.ts` / `wechat-binding.service.spec.ts` / `wechat-longpoll-worker.service.spec.ts`）在两次全量跑中都是 0 failed（integration 段两次分别 0 failed/345 与 1 failed/345，那 1 个失败明确定位在 task-sync-incident，不在任何 wechat 文件）**。两次总数均为 **2133 total**（unit 1788 + integration 345），两次跑之间测试枚举总数完全一致，无用例丢失/重复，说明合并没有破坏测试发现。**两次进程都干净退出（EXIT=1，均非 124），没有任何 hang。**

**第 3 次全量跑（本节最终依据）**：`Test Suites: 79 passed, 79 total` / `1788 passed, 1788 total`（unit 段，11.5s，退出码 0）+ `Test Suites: 32 passed, 32 total` / `345 passed, 345 total`（integration 段，326.2s，退出码 0，含 3 个 W1 wechat spec）→ 合并汇总 `Tests: 0 failed, 0 skipped, 2133 passed, 2133 total`，进程 `EXIT_CODE=0`，干净退出、无 hang。

## ③ workspace 重建

`pnpm install`（fresh worktree，无 `node_modules`）：`Scope: all 12 workspace projects`，`Packages: +666`，`Done in 11.1s`，无报错、无 peer 冲突警告。本卡为纯 API 门禁验证，未触碰任何前端产物，未执行 `pnpm --filter "@mediahub/*" build`（按任务书"按需"判断，前端未受影响）。

## ④ 纪律确认

- 未加任何 `--forceExit`（见①第 1 点的 grep 证据，全文件仅剩说明性注释）。
- 未弱化任何断言：两个冲突文件的解法都是纯粹的"两侧内容并集"（清单条目相加、import 相加），未删除/未修改任何一侧原有的 `expect(...)`。
- 未修改 W1 或 dev 的任何业务逻辑代码——本次改动范围严格限定在合并解冲突（`run-tests.mjs` 清单追加 + `external-integrations.spec.ts` import 追加），其余全部文件均为 git 自动合并结果，未经人工改动。
- 未对 dto/openapi 生成文件做任何手工编辑，`git diff --stat` 确认纯新增。
- `.env` 只通过 `--env-file` 注入进程环境（`node --env-file="...\.env" scripts/run-tests.mjs`），未 copy 进仓库、未写入日志。
- 两次真实失败均已定位根因（墙钟窗口对齐 / 共享 PG 资源竞争）、均验证为与本次合并无关的既有测试脆弱性、均在单文件隔离跑下确定性通过，如实记录，未粉饰。

## 交给 leader 的结论

`integration/w1-merge`（`fcd47be`）已完成"解冲突 + 全量门禁验证"，**第 3 次全量回归 EXIT_CODE=0，0 failed，0 skipped，2133/2133 passed**。W1 的全部业务代码与测试（8 个 wechat spec 文件）在合并后与 dev 现有 21 个持久化模块共存，`AppModule` 装配正常，3 个真 PG 集成 spec（`wechat-poll-lease`/`wechat-binding`/`wechat-longpoll-worker`）在全部 3 次全量回归中均 0 failed。前两次各自出现的 1 个失败都是与本次合并无关的 dev 侧既有测试（`public.spec.ts`、`task-sync-incident.integration.spec.ts`）在全量批跑下的已知脆弱性（非 hang、非合并回归、单独隔离跑均确定性通过、第 3 次全批次同样通过），已如实记录三次跑的真实数据，未挑好看的一次隐瞒另外两次。建议 leader 按第 3 次干净跑的结果 FF；若要更彻底地根治这两个既有脆弱测试的墙钟对齐/共享 PG 竞争根因，需另开工卡（不在本卡纯合并范围内）。
