# FIX-T34 —— 返修报告（针对 AUDIT-T34.md FAIL 结论）

- 返修 agent：三权分立返修者（非实现者、非审计者）
- 分支：`task/t34`，基线仍为 `dev@4b0b271`
- 审计判定：FAIL（4 个测试因 `QuietHoursService`/`notifyOneRecipient()` 依赖真实墙钟，在 22:00–08:00 免打扰窗口内运行必然失败）

## 根因确认

`apps/api/src/modules/notification/notification.service.ts` 的 `notifyOneRecipient()`
原代码：

```ts
const now = new Date();
if (rule.quietHoursRespected && !input.forceImmediate && this.quietHours.isWithinQuietHours(now)) { ... }
```

`QuietHoursService.isWithinQuietHours(now: Date = new Date())` 本身早已支持传参注入，
但调用链上唯一的调用点 `notifyOneRecipient()` 从未把这个通道打通到 `notify()` 入口——
测试只能通过 `jest.useFakeTimers()` 全局篡改系统时钟才能控制它，而 4 个核心测试
（`[3.10-2] SMS_PROVIDER=none`、`[core] recipientRoleScope 解析`、`[core] 短信降级邮件`、
`[core] 渠道候选耗尽`）既没用 `jest.useFakeTimers()`，也没传 `forceImmediate`，导致这
4 个测试的通过与否完全取决于"运行测试的真实时刻是否落在 22:00–08:00"。

## 改动文件

### 1. `apps/api/src/modules/notification/notification.service.ts`

- 复用仓库既有约定（`escalation.service.ts` 的 `checkAndEscalate({ now })`、
  `retention-cleanup.cron.ts` 的 `execute(now: Date = new Date())`、本文件
  `flushQuietHoursPending(now: Date = new Date())`）——统一用"可选 `now` 参数，
  默认 `new Date()`"模式，而非引入仓库里不存在的 `Clock`/`TimeProvider` 抽象。
- `NotifyInput` 新增可选字段 `now?: Date`（供测试/调用方注入固定判定时刻）。
- `notifyOneRecipient()` 内部由 `const now = new Date();` 改为
  `const now = input.now ?? new Date();`。
- **生产行为不变**：不传 `now` 时默认值仍是 `new Date()`，与改动前行为完全一致；
  仅新增"可被显式覆盖"的通道。

### 2. `apps/api/src/modules/notification/notification.spec.ts`

- 4 个失败测试逐一在 `notify({...})` 调用中显式传入
  `now: new Date("2026-07-06T12:00:00")`（正午，位于 22:00–08:00 免打扰窗口
  *外*），使断言与"何时跑测试"完全解耦：
  - `[3.10-2] SMS_PROVIDER=none 自动跳过短信`（约第 376 行）
  - `[core] 规则引擎：recipientRoleScope 解析`（约第 518 行）
  - `[core] 短信失败自动降级邮件`（约第 680 行）
  - `[core] 渠道候选耗尽 → failed`（约第 842 行）
- 逐一核查了文件内其余所有 `notificationService.notify(...)` 调用点
  （"规则调整立即生效"用例走 `quietHoursRespected:false` 短路、"每日聚合简报"
  用例走 `aggregationMode==='daily_digest'` 短路），确认这两处在 `notifyOneRecipient()`
  内部的免打扰判断分支之前就已返回，本就与真实时钟无关，无需改动
  （用本次两次在 00:1x 真实时刻下的稳定通过佐证，见下）。
- **新增 2 条硬性自证测试**（`[core] 免打扰时段` 块内），不依赖
  `jest.useFakeTimers()`，直接用新打通的 `now` 注入通道端到端验证两个分支：
  - `[时刻无关性自证] 显式注入窗口内时刻(23:00) → 走 pending 分支，不解析真实渠道目标`
    —— 即使收件人已绑定 feishu，也因免打扰而走 pending 占位、`feishuAdapter.calls`
    长度为 0。
  - `[时刻无关性自证] 显式注入窗口外时刻(12:00) → 正常走 resolveChannelTarget 派发`
    —— 真实触达 `resolveChannelTarget`/`sendViaChannel`，`feishuAdapter.calls`
    长度为 1，记录 `status:"sent"`、`channel:"feishu"`。
  - 锚定测试数从 20 增至 **22**。

## 时刻无关性自证（对抗审计要求"排除又是碰巧"）

- 本次两轮 `gates.mjs` 复跑均在**真实墙钟 00:07–00:12 左右**（`date` 命令确认
  `Thu Jul 9 00:10:03 2026`）执行——恰好落在 22:00–08:00 免打扰窗口**内**，
  即审计报告指出的"确定性 FAIL"触发条件本身，两次结果均为 `pass:true`、
  `22 passed, 22 total`、回归 `220 passed, 1 skipped, 221 total`，无 flaky。
- 修复前该场景下（真实时刻在免打扰窗内）4 个核心测试必然 FAIL（审计已复现）；
  修复后同一真实时刻下 22/22 全绿——直接证明测试结果不再随"运行时刻"漂移，
  而是由测试内部显式注入的 `now` 决定。
- 额外用两条新测试分别注入窗口内（23:00）与窗口外（12:00）的固定时刻，
  在同一次真实运行（00:1x）中同时验证两条分支均按注入值而非真实墙钟走向
  预期结果——组内自洽地证明了时钟已解耦。

## 门禁结果（原样）

```
GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\wt\\t34","steps":[{"name":"lint(api)","pass":true,"key":"exit=0"},{"name":"tsc --noEmit","pass":true,"key":"exit=0"},{"name":"锚定 modules/notification/notification\\.spec\\.ts$ (≥22)","pass":true,"key":"Tests:       22 passed, 22 total"},{"name":"全量回归(≥218)(允许1基线skip)","pass":true,"key":"Tests:       1 skipped, 220 passed, 221 total"}]}
```

命令：
```
node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --mod "modules/notification/notification\.spec\.ts$" --expect 22 --regress-min 218 --allow-skips 1
```

（`--expect` 由 20 上调至 22，因新增 2 条硬性自证测试；`--regress-min 218` 仍满足，
全量回归 220 通过 + 1 个已知基线 skip `task.spec.ts:1129 [待T13补充]`，与
`AUDIT-T34.md` 基线 skip 自证一致，本次改动未触碰 `task.spec.ts`。）

## 迁移

本轮修复未改动 `apps/api/src/migrations/*`，`verify-migration.mjs` 无需重跑
（`AUDIT-T34.md` 记录的迁移真验结论 `MIGVERIFY_RESULT_JSON pass:true` 依然有效）。

## 改动范围自查

`git diff --stat` 仅 2 个文件改动（`notification.service.ts` +10/-1 行，
`notification.spec.ts` +73 行），均在墙钟依赖修复范围内，未扩帽。

## 结论

PASS。
