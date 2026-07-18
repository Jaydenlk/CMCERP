# DELIVERY-W2：微信个人号只读 ERP 查询

分支 `feature/w2-wechat-readonly`，off dev=98aea07。cwd=`E:\Agent program\CMC_ERP\mediahub\wt\w2`。

## ① 前置核实结论

### W1 现状（已合 dev）

- `apps/api/src/modules/im-gateway/wechat/wechat.adapter.ts` 已实现 `ImChannelAdapter` 四方法；`sendCard()` 恒返回 `UNSUPPORTED_CHANNEL_CAPABILITY`（协议无卡片，诚实不降级）；`sendMessage()` 消费一次性 `context_token`。
- **真实绑定模型与 docs/26 原文不同**：docs/26 §4 写的是"绑定码两步确认+六态状态机"，但实际落地是 `docs/27 §2.-1` 纠正后的**扫码即绑定**——`MemberWechatBinding` 只有两态 `ACTIVE|REVOKED`，服务端从 `get_qrcode_status` 的 `confirmed` 响应拿 `ilink_user_id`（即 `wechatUserId`）当场绑定 `Member`，不是绑定码流程。本卡按真实代码（两态）而非 docs/26 文本设计。
- **关键缺口（W2 的直接动因，非可选优化）**：`WechatLongpollWorkerService.handleInboundMessage()` 派发的 `NormalizedImEvent` 只带 `channel:"wechat_personal"` + `senderImUserId:message.fromUserId`，**从不携带 memberId**（与飞书/钉钉/企微同一架构约定：`NormalizedImEvent` 接口本身没有 memberId 字段，身份解析是 orchestrator 层职责）。`bot.module.ts` 此前**从未接线 `WechatAdapter.onEvent()`**（W1 卡边界原文"本卡不接 GLM/orchestrator"）——微信消息此前进不了 orchestrator，本卡是这条链第一次真正接通。

### orchestrator 现状

- `bot/orchestrator/` 是真实代码（T28 起），端到端 loop（收消息→GLM tool-calling→按 riskLevel 路由→回复）已在飞书通道跑通。
- `OrchestratorService.resolveMember()` 此前**只查 `ImAccountBinding`**（`imChannel: 'feishu'|'dingtalk'|'wecom'` 闭集），微信绑定走独立 `MemberWechatBinding` 实体（W1 明确不复用 `ImAccountBinding`，trap-5 纪律），**若不改这个方法，微信消息进 orchestrator 后 100% 落入"未绑定"分支，即使已完成 W1 扫码绑定**。
- 风险分级现状确认为二值 `low|high`（docs/26 §0 第2条记录的落差）：已注册的 `low` 工具里混着大量**写操作**——`create_task`/`update_task_progress`/`request_equipment_borrow`/`return_equipment`/`submit_timetable_ocr`/`confirm_timetable`/`generate_document` 全部 `riskLevel:'low'`。**这意味着"只读闸"不能按 `riskLevel!=='high'` 过滤**，必须是显式允许清单。
- `ConversationSession.imChannel`（`ConversationImChannel` 类型）此前是 `"feishu"|"dingtalk"|"wecom"|"web"` 闭集，**不含 `wechat_personal`**——W1 卡头部注释明确"该枚举只在真正发生对话时才需要"，即本卡范围。

### ChannelCapabilityPolicy 有无

**全仓核实：不存在**（`grep -r "ChannelCapabilityPolicy"` 全仓 0 命中，动工前已确认）。docs/16 §4.1/docs/26 §5.4.3 均提及但现状代码从未落地——**本卡新建**，不是复用。

### R9

`query_data`（既有 T31 工具）已经是干净的 R9 复用范式：`context.memberId`（服务端解析）作为查询锚点，透传给 `TimetableService`/`DashboardService`/`EquipmentService` 各自既有权限判断，不自建权限口子。本卡两个新工具延续同一范式，复用 `ContributionService.getLedger()`（C-1 三档：干事只见自己/DH+ 可查他人）与 `KnowledgeService.listItems()`（`canView()` 已发布全体可见/未发布仅创建者+DH/IC 可见）——**均为已落地服务方法，本卡零改动**。

---

## ② 实现

### 通道接线（打通"wechat 消息→memberId→orchestrator→只读工具"这条链）

1. **`ConversationImChannel` 新增 `"wechat_personal"`**（`conversation-session.entity.ts`）+ 迁移 `1783460000000-add-conversation-im-channel-wechat-personal.ts`（枚举新增值用"建新类型→迁列→删旧类型→改名"手法，非 `ALTER TYPE...ADD VALUE`，因 down() 需要安全逆向）。
2. **`OrchestratorService.resolveMember()` 新增微信分支**：`event.channel==='wechat_personal'` 时改查 `MemberWechatBinding(wechatUserId=event.senderImUserId, status='ACTIVE')`，而非 `ImAccountBinding`。`wechatBindingRepo` 用 `@Optional()` 注入（同 `taskBatchTokenStore` 既有降级约定），未接线时 fail-closed 返回 null，不影响任何既有飞书/钉钉/企微测试。
3. **`bot.module.ts` 接线 `WechatAdapter.onEvent()`**（此前完全未接线）：只接 `message_receive`（微信无卡片，不注册 `card_action` 分支）。新增 `imports: [WechatModule, ContributionModule]`、`TypeOrmModule.forFeature` 追加 `MemberWechatBinding`（`WechatModule` 内部虽已 forFeature 但未导出该 Repository token，本模块按既有先例——同 `RoleAssignment` 一样——自己再声明一份，不改动 `wechat.module.ts`）。

### 只读闸（`ChannelCapabilityPolicy`，新建）

两层防御，同一判据函数 `isActionAllowed()` 收口，不允许两处判断逻辑各写一份可能漂移：

- **第1层（可见性）**：`filterToolsForChannel()` 裁剪 `LlmService.chat()` 的 `tools` 参数——微信通道 GLM 物理上看不到允许清单外的工具 schema。飞书/钉钉/企微/web 恒等（不裁剪），回归安全。
- **第2层（可执行性，纵深防御，本卡在核实中发现并补上的缺口）**：`isToolCallAllowed()` 在 `routeToolCalls()` 执行前二次拦截——不依赖"GLM 不会调用它没看过的工具"这一假设（mock/replay provider、prompt injection 场景不能排除幻觉/伪造 tool_call）。命中即物理拒绝，`create_task.execute()` 从未被调用（见 mutation [3] 证据）。

**允许清单（显式登记，非按 riskLevel 黑名单）**：`query_data`（既有 T31 工具，复用不改）、`query_my_contribution`（新建）、`query_knowledge_items`（新建）。

### 新增两个只读工具

- `query_my_contribution`：包 `ContributionService.getLedger(context.memberId, {memberId, fromDate, toDate})`——**R9 锚点是 `context.memberId`（服务端解析），不是 GLM 产出的 `args.memberId`**，后者只作为"查询目标"参数透传，真实权限判断以前者为准（见 mutation [D]/测试[6] 证据）。
- `query_knowledge_items`：包 `KnowledgeService.listItems(context.memberId, {keyword, itemType, tags, page, pageSize})`，出参裁剪不透传 `feishuDocId`。

范围裁剪说明（诚实披露，非遗漏）：leader 任务书列"查任务/课表/设备可用性/贡献/知识库"五类，前三类已被既有 `query_data`（`my_tasks`/`member_availability`/`equipment_location`）覆盖，直接加入允许清单复用，不新增工具、不碰该文件。值班排班查询/ack/徽章查询**明确不在本卡范围**——docs/26 §5 STOP 条件本身也标注"值班查询范围是我的值班还是全组织值班表产品语义不确定"，未拍板不擅自实现；任务书原文"不含写/确认"也排除了 ack。

---

## ③ Mutation 自证：三项硬门双向证据（真实操作，非描述）

每项均为：改动源码→重跑 spec 观察真实 FAIL→还原源码→重跑观察真实 PASS，命令与输出摘录如下。

### 只读闸

**改动**：`channel-capability-policy.ts` `isActionAllowed()` 首行插入 `return true;`（恒放行，模拟"闸被拆掉"）。
**变红**（`channel-capability-policy.spec.ts` + `orchestrator.wechat-channel.spec.ts`）：
```
Test Suites: 2 failed, 2 total
Tests:       5 failed, 13 passed, 18 total
● [1] 微信通道只看到允许清单里的只读工具 —— Received 数组混入 create_task/publish_document/delete_knowledge_item/update_task_progress
● [3] 纵深防御：query_data 被误标 high 后仍被 wechat 通道看到
● [6]/[8] isToolCallAllowed 恒返回 true
● orchestrator.wechat-channel[3] executeSpy 被调用 1 次（应为 0）——write action 真被执行了
```
**还原后变绿**：`Tests: 18 passed, 18 total`。

### 通道隔离

**改动**：`orchestrator.service.ts` `getOrCreateSession()` 的 `sessionRepo.findOne()` `where` 里删掉 `memberId` 字段（只按 channel+resolvedAt+originatedFrom 查）。
**变红**（`orchestrator.wechat-channel.spec.ts`）：
```
Test Suites: 1 failed
Tests: 2 failed, 7 passed, 9 total
● [5] resultA.sessionId 与 resultB.sessionId 相同（两个不同微信成员被分进同一个 session）
● [6] messagesInSessionB 里出现了 "A的银行卡尾号1234"——B 的会话历史里读到了 A 的消息内容
```
这是真实复现的跨用户会话污染（同委托注入教训同一类 bug 形状：会话查找条件漏了身份维度）。
**还原后变绿**：`orchestrator.wechat-channel.spec.ts` + `orchestrator.spec.ts` 合计 `Tests: 32 passed, 32 total`。

### R9

**改动**：`query-my-contribution.action.ts` 把 `getLedger(context.memberId, ...)` 改成 `getLedger(args.memberId ?? context.memberId, ...)`（用 GLM 产出的目标 id 顶替服务端解析身份）。
**变红**（`wechat-lifestyle-tools.spec.ts`）：
```
Tests: 2 failed, 6 passed, 8 total
● [4] 干事 A 传 args.memberId=B → 期望 rejects.toThrow，实际 resolved {"entries": []}
● [6] R9 锚点：攻击者 A 伪装查询 B → 期望 rejects.toThrow，
     实际 resolved 出真实数据 {"entries":[{"rawScore":99,...,"memberId":"（受害者B）"}]}
```
第 [6] 条是最直观的证据：攻击者 A 的请求真的读到了受害者 B 的真实贡献分（99分），证明"R9 锚点必须是服务端解析身份而非 GLM 参数"这条判据不是形式主义断言。
**还原后变绿**：`Tests: 8 passed, 8 total`。

---

## ④ 联调点清单（标清，未做，等 leader→用户）

1. **真微信号收发验证 R9 隔离**：本卡全部证据为单元/桩件级（`FakeBotDb`/`FakeContributionDb`/`FakeKnowledgeDb` + `LLM_PROVIDER=mock`），未用真实微信号跑通"两个真实成员各自扫码绑定→各自发消息→互不可见"。可先用可控测试号验证（docs/26 §5 卡元数据"部分需要真机联调"）。
2. **W0 第7项生死判据（保活/重连）未测**：不阻塞本卡代码——本卡只消费 `WechatAdapter.onEvent()`/`MemberWechatBinding`，不改动 `WechatLongpollWorkerService` 的重连/offset 逻辑。但 W2 真机验收依赖它：若长轮询进程不稳定（掉线/需要重扫码），微信通道的只读查询体验直接失效，这是运维前置而非代码前置。
3. **`context_token` 秒级时效**：只读查询若真接 GLM（非 mock）会有网络延迟，`sendMessage()` 消费的是"最近一条入站 context_token"（`WechatAdapter.pendingContextTokens`，进程内存态，一次性消费）——若查询耗时导致 token 过期或被下一条入站消息的新 token 覆盖，回复会失败（`NO_ACTIVE_CONTEXT_TOKEN`）。本卡 mock provider 下无此风险（同步返回），真机联调需关注。
4. **真实 GLM tool-calling 行为**：本卡"决策能力"测试全部走 `MockProvider` 固定规则（`wechat-lifestyle-tools.mock-rules.ts`），未验证真实 GLM 模型面对微信通道裁剪后的工具 schema 时的选择行为（如是否会更倾向"幻觉"出允许清单外的工具名，从而触发第2层执行闸）——理论上第2层闸已覆盖这个风险，但真实模型行为需真机/replay fixture 补充观察。

## ⑤ 验证结果

- **单 spec 退出码**（逐条命令 + 结果）：
  - `channel-capability-policy.spec.ts`：9 passed，exit=0
  - `orchestrator.wechat-channel.spec.ts`：9 passed，exit=0
  - `actions/wechat-lifestyle/wechat-lifestyle-tools.spec.ts`：8 passed，exit=0
  - `orchestrator.spec.ts`（回归）：23 passed，exit=0（飞书全部既有用例不受影响）
  - `src/modules/bot`（全模块回归）：16 suites / 179 tests passed，exit=0
  - `health.spec.ts`（真实 AppModule 全量冷启动，真 DB/Redis，`LLM_PROVIDER=mock`）：1 passed，exit=0——确认 `bot.module.ts` 新增的 `WechatModule`/`ContributionModule`/`MemberWechatBinding` 依赖图在真实 DI 容器下无环、无缺失 provider。
- **迁移真验**：`node scripts/verify-migration.mjs --reverts 1` → `MIGVERIFY_RESULT_JSON:{"pass":true,...}`（空库全量 up→down×1→re-up 全绿，39 个迁移全部执行成功）。
- **`tsc --noEmit -p tsconfig.json`**：exit=0，零类型错误。
- 命令模板（均已按此实跑）：
  ```
  cd apps/api && LLM_PROVIDER=mock node --env-file="E:\Agent program\CMC_ERP\mediahub\.env" node_modules/jest/bin/jest.js --runInBand --config jest.config.ts <spec>
  ```

## 未做/明确排除（诚实披露）

- 值班排班查询与提醒 ack、贡献徽章查询——docs/26 §5 STOP 条件未拍板 + 任务书"不含写/确认"，不实现。
- 真机验收（见④联调点清单）。
- `query_data`/既有工具本身零改动（复用，未新增查询逻辑）。

## 变更文件清单

```
新增:
  apps/api/src/migrations/1783460000000-add-conversation-im-channel-wechat-personal.ts
  apps/api/src/modules/bot/orchestrator/channel-capability-policy.ts
  apps/api/src/modules/bot/orchestrator/channel-capability-policy.spec.ts
  apps/api/src/modules/bot/orchestrator/orchestrator.wechat-channel.spec.ts
  apps/api/src/modules/bot/orchestrator/actions/wechat-lifestyle/query-my-contribution.action.ts
  apps/api/src/modules/bot/orchestrator/actions/wechat-lifestyle/query-knowledge-items.action.ts
  apps/api/src/modules/bot/orchestrator/actions/wechat-lifestyle/wechat-lifestyle-tools.mock-rules.ts
  apps/api/src/modules/bot/orchestrator/actions/wechat-lifestyle/wechat-lifestyle-tools.spec.ts

修改:
  apps/api/src/modules/bot/entities/conversation-session.entity.ts   （ConversationImChannel 新增 wechat_personal）
  apps/api/src/modules/bot/orchestrator/orchestrator.service.ts       （resolveMember 微信分支 + ChannelCapabilityPolicy 接线，两层）
  apps/api/src/modules/bot/orchestrator/actions/index.ts              （registerWechatLifestyleTools 追加）
  apps/api/src/modules/bot/bot.module.ts                              （WechatModule/ContributionModule 接线，onEvent 挂载）
  apps/api/src/modules/bot/test-support/fake-bot-db.ts                （wechatBindings 假仓储追加）
```
