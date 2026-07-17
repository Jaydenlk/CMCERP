# DELIVERY-G64 — 6 个中招 spec 改用 createSafeTestingModule + forceExit 处置

分支 `feature/g64-test-teardown`，基线 dev=`69465f6`。helper 已由 leader 建在
`apps/api/test-support/safe-testing-module.ts`（本次一并 commit，之前是 untracked）。

## 1. 6 个 spec 的改动

全部只做同一类改动：把 `Test.createTestingModule({ imports: [...] })` 换成
`createSafeTestingModule({ imports: [...] })`（保留原来所有 `.overrideProvider()`
链和全部测试断言，一条没删没弱化）。

| # | 文件 | 改动点 |
|---|---|---|
| 1 | `apps/api/src/health/health.spec.ts` | import 换成 `createSafeTestingModule`（相对路径 `../../test-support/safe-testing-module`），`beforeAll` 里 `Test.createTestingModule({imports:[AppModule]}).compile()` → `createSafeTestingModule({imports:[AppModule]}).compile()` |
| 2 | `apps/api/test/task-sync-command-port.spec.ts` | 同上（相对路径 `../test-support/safe-testing-module`）。文件头"跳过 FEISHU_APP_ID/SECRET"的 IIFE **保留未删**——判断为无害但已是伪防护（见下方 §3 说明），不在本次改动范围，只换了 `Test.createTestingModule` 调用本身 |
| 3 | `apps/api/test/c4-file-binding.spec.ts` | 同上，**保留** `.overrideProvider(REDIS_CLIENT)` / `.overrideProvider(getQueueToken(FEISHU_WRITE_QUEUE_NAME))` / `.overrideProvider(FeishuWriteProcessor)` 三条不动，只把最外层 `Test.createTestingModule` 换掉。文件头 IIFE 同 #2，保留未删 |
| 4 | `apps/api/test/privacy-sweep.spec.ts` | 同 #3 的 override 链保留手法；另外**更新了文件头"0. env 预加载"注释**（原文声称"跳过 FEISHU_APP_ID/SECRET 就不建立飞书长连接"），改为说明：单文件用 `node --env-file=.env` 跑时 Node 在 IIFE 执行前已把 `.env` 全量写进 `process.env`，这两个 key 早就存在，原来的"跳过"对 `process.env` 已经没有实际效果（伪防护，已用真实 WS SDK 日志证实，见 §3）；真正生效的防护现在是 helper 里的 `overrideProvider(FeishuEventSubscriber)` |
| 5 | `apps/api/test/task-sync-reconciliation.integration.spec.ts` | **原来零防护**——直接 `Test.createTestingModule({imports:[TypeOrmModule.forRoot(...), TaskSyncModule]}).compile()`，不经 AppModule。`TaskSyncModule` 通过 `NotificationModule → ImGatewayModule` 间接持有 `FeishuEventSubscriber`，`NotificationModule` 自身注册了 `NotificationRequiredDeliveryRecoveryService`/`AnnouncementDeliveryRecoveryService`，三个泄漏源全部在场。换成 `createSafeTestingModule({imports:[TypeOrmModule.forRoot(...), TaskSyncModule]}).compile()` |
| 6 | `apps/api/test/task-sync-run-finalizer.integration.spec.ts` | 同 #5，同样原来零防护、同样的间接依赖链，同样的改法 |

`apps/api/scripts/run-tests.mjs` 的改动见 §4（不是 spec，是 forceExit 处置）。

## 2. 单文件验证证据（每个 EXIT 码 + 耗时）

验证命令（对每个文件跑了一次）：
```
cd apps/api && timeout 90 node --env-file="E:\Agent program\CMC_ERP\mediahub\.env" node_modules/jest/bin/jest.js --runInBand --config jest.config.ts <spec>
```

**先说一个重要的诚实修正**：leader 交代"改前跑应该是 124"，但实测**全部 6 个
spec 在改动前单文件跑就已经是 EXIT=0**（不是 124），耗时都在 5～10s。这与
health.spec.ts/privacy-sweep.spec.ts 自己文件头早有的注释一致——WSClient 残留
句柄问题是"多文件累积在同一个 `--runInBand` 单进程里才会真挂起"（`run-tests.mjs`
里 forceExit 那段注释写得很清楚：单文件不触发，是 4 个 AppModule spec 一起跑在
同一进程时残留句柄累积才让进程真挂起，`timeout 60` 验证过 EXIT=124）。所以单文件
维度做不出"改前 124 → 改后 0"这种对照。

改用能做出来的诚实对照：**改前的日志里能看到真实飞书 WS SDK 在建长连接
（`event-dispatch is ready` / `ws client ready` / `ws client closed manually
(force)`），改后这些日志全部消失（helper 把 FeishuEventSubscriber 整个
override 成 noop，boot 期根本不会去 new 真实 WSClient）**。这才是真正证明
"泄漏源被拔掉了"，而不是"这次运气好没撞上"。

| # | 文件 | 改前 EXIT | 改前 WS 日志行数 | 改前耗时 | 改前 tests | 改后 EXIT | 改后 WS 日志行数 | 改后耗时 | 改后 tests |
|---|---|---|---|---|---|---|---|---|---|
| 1 | health.spec.ts | 0 | 5 | 5.68s | 1/1 | **0** | **0** | 2.6~3.3s | 1/1 |
| 2 | task-sync-command-port.spec.ts | 0 | 5 | 5.62s | 7/7 | **0** | **0** | 3.0~3.7s | 7/7 |
| 3 | c4-file-binding.spec.ts | 0 | 5 | 5.79s | 3/3 | **0** | **0** | 3.0~3.6s | 3/3 |
| 4 | privacy-sweep.spec.ts | 0 | 5 | 5.78s | 42/42 | **0** | **0** | 3.4~3.9s | 42/42 |
| 5 | task-sync-reconciliation.integration.spec.ts | 0 | 5 | 7.95s | 16/16 | **0** | **0** | 4.3~5.0s | 16/16 |
| 6 | task-sync-run-finalizer.integration.spec.ts | 0 | 4 | 10.14s | 12/12 | **0** | **0** | 8.9~9.5s | 12/12 |

（"WS 日志行数"= `grep -c '\[ws\]' <jest输出>`，命中 `@larksuiteoapi/node-sdk`
真实打的 `console.info` 日志，只有真的去连长连接才会出现。）

**结论**：6/6 全部单文件验证 EXIT=0，测试数量改前改后完全一致（没有断言被删或
被跳过），且改后确认真实外部飞书长连接不再被建立（原来测试会拿 `.env` 里的
真实 `FEISHU_APP_ID`/`FEISHU_APP_SECRET` 去敲真实飞书服务端，这本身也是不该在
测试里发生的副作用，helper 顺带把它也堵死了）。耗时普遍缩短 2~3 秒（少了一次
真实网络握手 + 关闭往返）。

**没有验不成的 spec**——6 个全部验成 EXIT=0。

## 3. "跳过 FEISHU env"IIFE 的处置（#2/#3 保留，#4 更新注释）

`task-sync-command-port.spec.ts`（#2）和 `c4-file-binding.spec.ts`（#3）文件头都有
一段手工解析 `.env`、故意跳过 `FEISHU_APP_ID`/`FEISHU_APP_SECRET` 两个 key 的 IIFE，
原意是"不把这两个 key 塞进 `process.env`，`FeishuEventSubscriber.onModuleInit()`
就会因为变量缺失而 return，不建长连接"。

判断：**这两处保留未删**。理由——

- 无害：保留它不会导致任何新问题，helper 的 `overrideProvider` 已经在真正兜底
  （无论 env 里有没有这两个 key，FeishuEventSubscriber 都被替换成 noop 生命周期）。
- 但确认是伪防护：本次验证用 `node --env-file=.env` 起进程，Node 在这段 IIFE
  执行**之前**就已经把 `.env` 全量写进 `process.env`（IIFE 里 `if (!(key in
  process.env))` 的 guard 直接短路，IIFE 的"跳过"动作对最终 `process.env` 毫无
  影响）——这正是改前基线日志里仍然能看到真实 WS SDK 连接日志的原因。
- 删不删都不影响正确性（helper 才是真正生效的防护），删除会增加这次改动的
  diff 面而收益为零，所以判断"留着"更保守。`privacy-sweep.spec.ts`（#4）单独
  更新了同一段注释（任务卡明确要求），把"IIFE 是唯一/主要防护"的措辞改成
  "helper 才是真正防护、IIFE 保留作双重防御但不再是依据来源"，避免以后有人
  照抄这段注释误判防护来源。#2/#3 的注释没有同等篇幅描述这个前提，判断不强制
  同步改，是次要文档一致性问题，不影响任何断言或运行结果。

## 4. forceExit 处置：**保留 + 加 TODO**（未去掉）

`apps/api/scripts/run-tests.mjs:244` 附近的 `--forceExit` **保留未删**，理由是
静态核查发现范围外的风险，不是"不确定就保守"的默认选择：

`run-tests.mjs` 里 `G55_INTEGRATION_SPECS` 清单（第 110~140 行）比 leader 交代的
6 个中招 spec 更长，里面还有 **3 个同样真启 `AppModule`、同样是裸
`Test.createTestingModule({ imports: [AppModule] })`、没有任何 override、
不在本次 6 个修复范围内**的 spec（已用 grep 确认）：

- `src/modules/bot/delegation/delegation-cross-user-injection.spec.ts`
- `src/modules/task-sync/task-sync-worker-app-wiring-closed.spec.ts`
- `src/modules/task-sync/task-sync-worker-app-wiring-enabled.spec.ts`

这三个文件同样会经 `AppModule → NotificationModule → ImGatewayModule` 拿到真实
`FeishuEventSubscriber`，理论上和改动前的 health.spec.ts 等 4 个文件是同一类
泄漏源。如果现在去掉 `--forceExit`，集成段 `--runInBand` 串行跑到这三个文件时
大概率会重新触发 forceExit 注释里描述的"残留句柄导致进程真挂起"（`timeout 60`
→ EXIT=124）——但这个判断**没有跑集成段去实测**，因为集成段有 20+ 个真集成
spec 串行跑很久，任务卡明确交代不要在本任务里跑这个会卡很久的全量。

所以按任务卡给的判断准则："若不确定去掉 forceExit 是否安全，保留 forceExit 但
在注释里标注 TODO"——已经在 `run-tests.mjs:244` 附近加了 TODO 注释，写清楚：
哪 6 个泄漏源已经被本次修复覆盖、哪 3 个还没有、以及为什么现在去掉不安全。
把"迁移这 3 个 spec 到 `createSafeTestingModule` + 全量集成段验证 + 去掉
forceExit"列为后续任务，留给 leader/后续 agent。

## 5. 断言完整性证明（没有弱化）

- 6 个 spec 改动前后测试用例数完全一致：1/1、7/7、3/3、42/42、16/16、12/12
  （见 §2 表格"改前 tests"列 vs "改后 tests"列）。
- diff 只涉及：import 语句（`Test`→`createSafeTestingModule`）、`beforeAll`/
  `buildAppHarness` 里那一行模块构建调用、privacy-sweep.spec.ts 头部一段注释、
  run-tests.mjs 里一段新增 TODO 注释。**没有触碰任何 `expect(...)`、任何
  `it(...)` 块、任何 `.skip`/`.todo`/`xit`/`xdescribe`**，可用 `git diff` 核对。
- `禁 any`：改动只引入了 `createSafeTestingModule` 一个函数调用和一个
  `import type { TestingModule }`，没有新增任何类型标注，更没有引入 `any`。

## 6. 明确没做、留给 leader/后续的事

- **没有跑全量门禁 / `gates.mjs`**（任务卡红线，会卡死）。
- **没有跑 `run-tests.mjs` 的完整集成段**（20+ 个真集成 spec 串行，耗时很长，
  任务卡明确排除）——所以"去掉 forceExit 后集成段是否真的不再挂起"这件事
  **没有被验证过**，只做了静态代码核查（见 §4），结论是"现在去掉不安全，
  留 TODO"。
- **没有迁移范围外的 3 个 AppModule spec**（bot/delegation、
  task-sync-worker-app-wiring-closed/enabled）——不在 leader 交代的 6 个之内，
  但 §4 已经把它们记录进 TODO，避免后续 agent 重新踩坑或误判 forceExit 可以
  安全去掉。

## 7. 改动文件清单

```
apps/api/test-support/safe-testing-module.ts        (leader 已建，本次一并 commit)
apps/api/src/health/health.spec.ts                   (改用 helper)
apps/api/test/task-sync-command-port.spec.ts         (改用 helper)
apps/api/test/c4-file-binding.spec.ts                (改用 helper，保留 override 链)
apps/api/test/privacy-sweep.spec.ts                  (改用 helper，保留 override 链，更新头部注释)
apps/api/test/task-sync-reconciliation.integration.spec.ts  (改用 helper，原零防护)
apps/api/test/task-sync-run-finalizer.integration.spec.ts   (改用 helper，原零防护)
apps/api/scripts/run-tests.mjs                        (forceExit 保留 + 新增 TODO 注释)
DELIVERY-G64.md                                       (本文件)
```
