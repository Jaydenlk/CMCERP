# DELIVERY-W2-RETURNFIX：W2 微信只读通道委托旁路返修交付

返修对象：`feature/w2-wechat-readonly@8453801`，返修 worktree
`E:\Agent program\CMC_ERP\mediahub\wt\w2`。依据审计报告
`wt\w2\AUDIT-W2-SOL.md`（sol+sonnet 对抗双审，总判 FAIL，唯一阻塞项：§1
委托旁路 CONFIRMED）。本次只做返修，不合并（集成是后续的事）。

---

## ① 洞复述 + 独立核实

**审计原话（`AUDIT-W2-SOL.md` §1/§7/§8）**：`bot.module.ts` 把
`WechatAdapter.onEvent()` 接到与飞书**共用**的 `OrchestratorService
.handleMessageReceive()`，该方法在 `ChannelCapabilityPolicy` 只读闸生效
（`filterToolsForChannel()`/`isToolCallAllowed()`）之前，无条件调用 T48b
委托子系统的 `delegationHooks`（`tryRouteAsDelegationTarget()` /
`handleInitiatorMessage()`），判断只看 `this.delegationHooks` 是否存在，
不看 `event.channel`。委托意图识别（`delegation-mock-parser.ts
.parseDelegationIntent()`）是纯关键字匹配，不经 GLM/tool-calling，不受
`WECHAT_PERSONAL_ALLOWED_TOOLS` 白名单约束。两条攻击路径：
1. 微信用户发"帮我去找 X 约个时间"，`X` 不存在或撞名（`candidates.length
   !== 1`）→ `delegation-orchestrator.service.ts:159-168`
   直接 `delegationService.create({...})` + `transitionStatus(...,
   "target_unreachable")`——**真实写入 `Delegation` 表**，完全绕过只读闸。
2. `X` 恰好命中 1 个真实活跃成员 → `delegation-orchestrator.service.ts
   :183-185` 用 `event.channel="wechat_personal"` 查询
   `ImAccountBinding`（真实 Postgres 枚举 `im_account_channel_enum` 只有
   `feishu/dingtalk/wecom` 三值，不含 `wechat_personal`）→ 运行时抛未捕获
   `invalid input value for enum` 异常，`handleMessageReceive()` 只有
   `try/finally`（finally 只撤表情），异常直接冒出，消息处理崩溃。

**独立核实结论**：读了 `orchestrator.service.ts:280-407`
（`handleMessageReceive()` 全文）、`bot.module.ts:263-321`（两个 adapter
共用同一 `OrchestratorService` 实例、`setDelegationHooks()` 无条件调用一次）、
`delegation-orchestrator.service.ts:133-243`（`handleInitiatorMessage()`
全文，两条分支代码位置与审计描述完全一致）——确认审计描述属实，两条路径
均真实可达（返修前）。`orchestrator.wechat-channel.spec.ts` 的
`buildOrchestrator()` 从未调用 `setDelegationHooks()`，`this.delegationHooks`
在该文件全部既有用例里恒为 `undefined`，与生产环境（`bot.module.ts` 已
接线）行为不同——这正是漏洞在既有测试里未被发现的根因，审计对此的判断
同样属实。

---

## ② 返修：微信只读通道不进委托流程

**判据落地位置**：新增 `ChannelCapabilityPolicy.isDelegationAllowedForChannel
(channel)` 静态方法（`channel-capability-policy.ts`，只读通道
`wechat_personal` 返回 `false`，其余通道恒 `true`）——不改动
`isActionAllowed()`/`filterToolsForChannel()`/`isToolCallAllowed()`
三个既有方法的任何一行（审计已确认这层只读闸本身闭合，本次严格不动）。

**接线位置**：`orchestrator.service.ts.handleMessageReceive()` 两处
`delegationHooks` 调用点均加前置判断：

```ts
// 第一处（§3.4 会话路由第一判据，tryRouteAsDelegationTarget）
if (
  this.delegationHooks &&
  ChannelCapabilityPolicy.isDelegationAllowedForChannel(event.channel)
) {
  const routed = await this.delegationHooks.tryRouteAsDelegationTarget(event, member, adapter);
  ...
}

// 第二处（§3.3 步骤①，handleInitiatorMessage）
if (
  this.delegationHooks &&
  ChannelCapabilityPolicy.isDelegationAllowedForChannel(event.channel)
) {
  const initiatorResult = await this.delegationHooks.handleInitiatorMessage(...);
  ...
}
```

选择理由：这正是审计报告 §8 处置建议第 1 条给出的方案（"在
`handleMessageReceive()` 对 `delegationHooks` 两处调用点加
`event.channel !== WECHAT_PERSONAL_CHANNEL` 前置判断"），且是最贴合现有
代码结构的最小改动——不改 `ChannelCapabilityPolicy` 只读闸本身、不改
R9、不改 `delegation-orchestrator.service.ts` 的编排逻辑本身，只在
"委托是否可达"这一判断点补一道通道闸。委托子系统对微信通道恒不可达
（两处调用点均短路），微信"只读"承诺不再被委托子系统绕过。

**枚举异常路径**：确认已随委托旁路一并堵死——`delegation-orchestrator
.service.ts:183-185` 那条 `imBindingRepo.findOne({imChannel:
"wechat_personal"})` 查询只存在于 `handleInitiatorMessage()` 内部，而
该方法现在对微信通道恒不会被调用（见④ mutation 证据 [10]：
`handleInitiatorSpy` 断言 `not.toHaveBeenCalled()`），该路径不可达。
未给 `im_account_channel_enum` 加 `wechat_personal` 值（微信只读不需要
委托，任务书明确禁止为"支持"而放宽枚举）。

---

## ③ `findOpenSessionForMember()` 补 `originatedFrom` 过滤

`delegation-orchestrator.service.ts` 的 `findOpenSessionForMember()`
（委托目标路由判定 `tryRouteAsDelegationTarget()` 唯一消费者）此前只按
`{memberId, imChannel}` 查询、`order:{createdAt:"DESC"}` 取最近一条，与
唯一写入侧 `getOrCreateSessionForMember()`（恒打 `originatedFrom:
'delegation'` 标记）的约定不一致，也与 `OrchestratorService
.getOrCreateSession()`（恒限定 `originatedFrom:'direct'`）不对称——若某
成员在委托会话之外还有更新的 `direct` 常规会话，本方法可能挑中错误的
会话（同 G50 类的隐藏跨用户会话查询风险，审计 §2/§8 建议②，非阻塞但要求
同批修复）。

```ts
private async findOpenSessionForMember(
  memberId: string,
  channel: NormalizedImEvent["channel"],
): Promise<ConversationSession | null> {
  return this.sessionRepo.findOne({
    where: {
      memberId,
      imChannel: channel as ConversationImChannel,
      originatedFrom: "delegation",   // 新增
    },
    order: { createdAt: "DESC" },
  });
}
```

`delegation-orchestration.spec.ts` 全部 19 个既有用例（含 [1]-[18]，
覆盖委托 target 会话路由/隔离/B→A 注入回归）跑通无回归——委托 target
session 本就恒为 `originatedFrom:'delegation'`，本改动只是把隐含假设
显式化为查询条件，不改变任何既有正确路径的行为。

---

## ④ mutation 自证（双向证据）

**新增测试**：`orchestrator.wechat-channel.spec.ts` 新增 [9]/[10]（附带
新 `buildOrchestratorWithDelegation()` helper，真实接线
`DelegationOrchestratorService`，同 `bot.module.ts.onModuleInit()`/
`delegation-orchestration.spec.ts.buildHarness()` 一致的
`setDelegationHooks()` 装配方式——这是本次返修刻意补齐的落差：本文件
其余用例从未真实接线委托钩子，测不出这个漏洞）：

- **[9]** 微信用户发 "帮我去找不存在的人约一下开会时间"（姓名 0 命中，
  旧代码会直接写 `Delegation` 表的分支）：
  `jest.spyOn(delegationOrchestrator, "tryRouteAsDelegationTarget")` /
  `"handleInitiatorMessage"` 断言 `not.toHaveBeenCalled()`；
  `db.delegations` 断言 `toHaveLength(0)`；消息仍正常处理
  （`result.handled === true`，走原有只读闸对话链路，不是被吞掉）。
- **[10]** 微信用户发 "帮我去找张三约一下开会时间"（`张三` 是真实活跃
  成员，姓名恰好 1 个匹配，旧代码这条路径会触达
  `imBindingRepo.findOne({imChannel:"wechat_personal"})`，真实 Postgres
  上会抛枚举异常）：`handleInitiatorSpy` 断言 `not.toHaveBeenCalled()`
  （证明该查询代码路径根本没有被执行到，不需要真实 Postgres 就能证明
  "不可达"）；`db.delegations` 断言空；`await` 直接调用不抛异常。

**Red（掏空判定，见 §8 处置建议第 1 条对应的 mutation H）**：把
`orchestrator.service.ts` 两处 `if (this.delegationHooks &&
ChannelCapabilityPolicy.isDelegationAllowedForChannel(event.channel))`
还原成裸 `if (this.delegationHooks)`，跑：

```
NODE_ENV=test LLM_PROVIDER=mock node --env-file=...\.env \
  node_modules/jest/bin/jest.js --runInBand --config jest.config.ts \
  src/modules/bot/orchestrator/orchestrator.wechat-channel.spec.ts -t "\[9\]|\[10\]"
```

结果：**2 failed**（`tryRouteSpy`/`handleInitiatorSpy` 均 `Received number
of calls: 1`，`[9]` 断言 `tryRouteAsDelegationTarget` 被真实调用一次，
`[10]` 断言 `handleInitiatorMessage` 被真实调用一次——委托钩子被真实
触发，证明测试确实在测这条防线，不是摆设）。

**Green（还原判定）**：恢复两处判断，重跑同一命令 + 全文件：

```
Tests: 11 passed, 11 total   （orchestrator.wechat-channel.spec.ts 全文件）
```

双向证据完整：掏掉判定→红（2 failed，委托钩子被真实调用）；判定在→绿
（11 passed）。

---

## ⑤ 单 spec 退出码 + 原 W2 测试不回归 + tsc

命令模板：`cd apps/api && NODE_ENV=test LLM_PROVIDER=mock node
--env-file="E:\Agent program\CMC_ERP\mediahub\.env"
node_modules/jest/bin/jest.js --runInBand --config jest.config.ts <spec>`
（未跑全量门禁，按纪律避免与另一条 G73 门禁线抢跑；`delegation-cross
-user-injection.spec.ts` 需要真实 `AppModule`+Postgres boot，按"单元/
桩件级不启真 AppModule"纪律本次未跑，其涉及的 `findOpenSessionForMember`
逻辑已由同结构的 FakeBotDb 级 `delegation-orchestration.spec.ts` 覆盖）。

| Spec | 结果 | EXIT |
|---|---|---|
| `orchestrator/orchestrator.wechat-channel.spec.ts`（含新增 [9]/[10]） | 11 passed | 0 |
| `delegation/delegation-orchestration.spec.ts`（含 `findOpenSessionForMember` 消费方 [1]-[18]） | 19 passed | 0 |
| `orchestrator/channel-capability-policy.spec.ts` | 全部 passed（与 orchestrator.spec.ts 合并跑：51 passed） | 0 |
| `orchestrator/orchestrator.spec.ts` | 同上合并跑，51 passed | 0 |
| `delegation/delegation-mock-parser.spec.ts` + `delegation-state-machine.spec.ts` + `delegation.service.spec.ts` | 44 passed | 0 |
| `orchestrator/actions/wechat-lifestyle/wechat-lifestyle-tools.spec.ts` + `orchestrator/bot-riskgate.spec.ts` | 18 passed | 0 |

`tsc --noEmit -p apps/api/tsconfig.json`：无输出，**0 错误**。

原 W2 测试（[1]-[8] resolveMember/只读闸/通道隔离/飞书回归）全部保持
`passed`，未回归。

---

## 改动文件清单

- `apps/api/src/modules/bot/orchestrator/channel-capability-policy.ts`
  ：新增 `isDelegationAllowedForChannel()` 静态方法（不改既有三个方法）。
- `apps/api/src/modules/bot/orchestrator/orchestrator.service.ts`
  ：`handleMessageReceive()` 两处 `delegationHooks` 调用点加通道前置判断
  + `DelegationHooks` 接口头部注释同步更新。
- `apps/api/src/modules/bot/delegation/delegation-orchestrator.service.ts`
  ：`findOpenSessionForMember()` 补 `originatedFrom: 'delegation'` 过滤。
- `apps/api/src/modules/bot/orchestrator/orchestrator.wechat-channel.spec.ts`
  ：新增 [9]/[10] mutation 测试 + `buildOrchestratorWithDelegation()` helper
  + 文件头注释同步。

未触碰：`ChannelCapabilityPolicy` 只读闸本身三个既有方法、R9 三个只读
工具的服务层权限判断、`resolveMember()` 微信绑定分支、迁移文件、
`im_account_channel_enum` 定义。
