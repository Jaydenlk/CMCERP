# DELIVERY-W-DELIVERY：微信通道回复送达返修交付

## 0. 背景复述

sol 对抗复审 `AUDIT-W2-RETURNFIX-SOL.md` §5/§9 CONFIRMED：`orchestrator.service.ts`
`handleMessageReceive()` 步骤④（原 :429）`await adapter.sendCard(target, card);`
无条件调用、不检查返回值；`WechatAdapter.sendCard()`（`wechat.adapter.ts:138-140`）
按设计恒返回 `{success:false, errorCode:"UNSUPPORTED_CHANNEL_CAPABILITY"}`（微信
协议无富交互卡片）。净效果：微信用户发"查一下我的任务"，后端正常命中
`query_data`、生成了结果，但结果卡片在 `sendCard()` 这一步静默失败，用户**收不
到任何文字回复**——阻断微信整体可用性。`sendUnboundGuidanceCardOnce()`（原
:773）同一缺口，未绑定引导卡片同样送不到。

`docs/26-W微信实现卡集.md:205` 要求 adapter 层"若微信不支持卡片，需明确降级或
抛不支持错误，二选一"；`WechatAdapter` 选了"抛不支持错误"这一半，orchestrator
层从未实现"检测到不支持就退化为纯文本"另一半——本卡补齐这另一半。

## 1. 方案选择：(a) 返回值检测 + 文本回退

选用任务书推荐的 (a) 而非 (b)（`isCardCapable(adapter)` 能力前置判断），理由：

1. **单一判据来源**：`WechatAdapter.sendCard()` 已经把"是否支持卡片"这个判断
   结果编码进它的返回值（`errorCode:"UNSUPPORTED_CHANNEL_CAPABILITY"`）——直接
   消费这个返回值就是"信任 adapter 自己最清楚自己支不支持"，不需要在
   orchestrator 层另建一份"哪些通道支持卡片"的静态判断表与 adapter 内部实现
   各自维护、逐渐漂移。
2. **(b) 判据来源反而更弱**：`isCardCapable()` 若按 `channel==="wechat_personal"`
   硬编码判断，等于在 orchestrator 层重新声明一遍 `WechatAdapter` 已经声明过
   的"不支持"事实，两处判断分别维护，未来某个通道行为变化时容易漏改一处；
   而 (a) 直接读返回值，`WechatAdapter` 改行为时 orchestrator 自动跟着变，不
   需要同步改两处。
3. `isReactionCapable()`（约 :133 区域）之所以用能力前置判断，是因为
   `addReaction`/`removeReaction` 在接口里本来就是**可选方法**（`typeof
   adapter.addReaction === "function"`），能力探测的判据就是"这个方法存不存
   在"；而 `sendCard()`/`sendMessage()` 是接口强制要求的必选方法，两个方法本
   身都"存在"，真正的判据是**调用后的返回结果**，用能力前置判断反而绕远。

## 2. 改动清单（文件:行，均以返修后行号为准）

### 2.1 `apps/api/src/modules/bot/orchestrator/bot-reply-card.ts`

新增导出函数 `cardToPlainText(payload: CardPayload): string`（文件尾部，
`buildUnboundGuidanceCard()` 之后）：从卡片 JSON 提取 `header.title.content`
（标题）+ 全部 `tag:"markdown"` 元素的 `content`（正文/字段——`buildStructured
Card()` 的 `summary`/`fields` 都是渲染成 `markdown` 元素落进 `body.elements`
的，见该函数实现），跳过 `tag:"button"`/`tag:"hr"`（按钮交互态、分割线在纯
文本里没有对应表达，不编造占位文案），用 `\n\n` 拼接。单一数据源：直接读
已经构造好的 `card` JSON，不是另起一份独立的"降级文案生成逻辑"。

### 2.2 `apps/api/src/modules/bot/orchestrator/orchestrator.service.ts`

- 新增 `import type { CardPayload }`（顶部 type import 块）+ `import {
  cardToPlainText }`（`./bot-reply-card` import 块）。
- 新增私有方法 `deliverCard(target, card, adapter)`（:831 附近）：调
  `adapter.sendCard()`，命中 `success===false && errorCode===
  "UNSUPPORTED_CHANNEL_CAPABILITY"` 时改调 `adapter.sendMessage(target, {
  text: cardToPlainText(card) })`。
- `handleMessageReceive()` 步骤④调用点（:442）：`await adapter.sendCard(target,
  card);` → `await this.deliverCard(target, card, adapter);`
- `sendUnboundGuidanceCardOnce()`（:804）：`await adapter.sendCard(target,
  buildUnboundGuidanceCard());` → `await this.deliverCard(target,
  buildUnboundGuidanceCard(), adapter);`
- 顺手收 §9.1（`handleCardAction()` 内 `handleDelegationCardAction` 调用点，
  约 :467-491）：在既有 `typeof value?.delegationId === "string" &&
  this.delegationHooks && adapter` 判断上追加
  `&& ChannelCapabilityPolicy.isDelegationAllowedForChannel(event.channel)`，
  使三处委托入口判断对称（当前微信不产生 `card_action` 事件所以本分支不可
  达，补上不依赖接线约定，纵深防御）。**未改动 `isDelegationAllowedForChannel`
  判据本体、`handleMessageReceive()` 内两处既有 delegationHooks 前置判断**
  ——`ChannelCapabilityPolicy` 源码文件（`channel-capability-policy.ts`）本
  次返修**零改动**。

### 2.3 测试文件（详见 §3/§4）

- `bot-reply-card.spec.ts`：新增 `cardToPlainText` 单测 [13]-[17]。
- `channel-capability-policy.spec.ts`：新增 `isDelegationAllowedForChannel()`
  单测 [9]-[10]（§9.4 顺手收）。
- `orchestrator.wechat-channel.spec.ts`：新增真实微信 `sendCard` 语义桩件
  `makeWechatRealisticAdapter()` + 集成测试 [11]-[13]。

## 3. 集成测试清单（`orchestrator.wechat-channel.spec.ts`）

新增 `makeWechatRealisticAdapter()`——**真实 `WechatAdapter.sendCard()` 语义**
的桩件：`sendCard()` 恒返回 `{success:false, errorCode:
"UNSUPPORTED_CHANNEL_CAPABILITY"}`（对照 `wechat.adapter.ts:138-140`），
`sendMessage()` 如实记录收到的文本。**不使用**本文件既有的 `makeFakeAdapter()`
——它的 `sendCard()` 恒 `success:true`（:121-124 区域），正是这个假件让本次
返修的 bug 在既有 11 条用例里长期不可见（既有用例只断言"卡片内容被构造出来/
被 push 进 `sentCards`"，从不断言"卡片真的被送达"）。

- **[11] 完整链路**：微信通道消息"查一下我的任务" → `makeFixedToolCallLlm`
  模拟 GLM 命中 `query_data` → `routeToolCalls()` 正常执行（复用既有 [4] 已验
  证的只读闸正向路径）→ `selectReplyCard()` 产出富卡片（标题"处理结果" + 字段
  `query_data:已处理`）→ `deliverCard()` 调 `sendCard()`（断言确实被调用一次
  且真按微信语义被拒）→ 检测到 `UNSUPPORTED_CHANNEL_CAPABILITY` → 改调
  `sendMessage()`。断言：`sentMessages` 长度 1，文本 `not.toBe("")`、
  `toContain("处理结果")`、`toContain("query_data")`、`toContain("已处理")`、
  `not.toContain("暂不支持")`——证明送达的是**真实卡片内容**，不是空壳/硬编码
  拒绝文案。
- **[12] 未绑定引导卡片同一路径**：微信陌生用户发消息 → `no_member_binding`
  分支 → `sendUnboundGuidanceCardOnce()` → 同样命中 `UNSUPPORTED_CHANNEL_
  CAPABILITY` → 降级。断言 `sentMessages` 长度 1，文本包含"还没绑定 ERP
  账号"/"登录 ERP → 个人设置 → 绑定飞书账号"（引导卡片真实文案）。
- **[13] 飞书零影响回归**：飞书通道消息，`sendCard()` 正常 `success:true`
  （复用既有 `makeFakeAdapter()`，对照真实 `FeishuAdapter.sendRaw()` 
  `response.code===0` 时的返回契约）→ 断言 `sentCards` 长度 1、`sentMessages`
  长度 **0**——`deliverCard()` 对飞书通道是恒等调用，不触发任何兜底。

`bot-reply-card.spec.ts` 新增 [13]-[17] 覆盖 `cardToPlainText()` 本身：轻量卡片
标题+正文拼接、富卡片 summary+fields 提取、确认卡片跳过按钮不泄露
`behaviors`/`callback` 字段、未绑定引导卡片真实文案提取、极端兜底（仅
header 无 body 元素时仍返回非空标题文本）。

`channel-capability-policy.spec.ts` 新增 [9]-[10]：`isDelegationAllowedForChannel
("wechat_personal")` → `false`；`feishu`/`dingtalk`/`wecom` → 均 `true`。

## 4. mutation 自证（双向证据）

**Mutation I（删掉整个降级分支）**：`deliverCard()` 改成只保留
`await adapter.sendCard(target, card);`，不检测返回值。重跑
`orchestrator.wechat-channel.spec.ts`：

```
FAIL ... [11] ... expect(adapter.sentMessages).toHaveLength(1)
      Expected length: 1 / Received length: 0
FAIL ... [12] ... expect(adapter.sentMessages).toHaveLength(1)
      Expected length: 1 / Received length: 0
Tests: 2 failed, 12 passed, 14 total
```

`[13]`（飞书零影响）保持绿——符合预期（飞书路径本就不触发降级分支）。

**Mutation J（保留降级分支但塞假文案，不真正提取卡片内容）**：
`cardToPlainText(card)` 换成硬编码 `"暂不支持该功能"`。重跑：

```
FAIL ... [11] ... expect(deliveredText).toContain("处理结果")
      Expected substring: "处理结果" / Received string: "暂不支持该功能"
FAIL ... [12] ... expect(deliveredText).toContain("还没绑定 ERP 账号")
      Expected substring: "还没绑定 ERP 账号" / Received string: "暂不支持该功能"
Tests: 2 failed, 12 passed, 14 total
```

证明新测试断言的是**真实内容**，不是弱断言"sendMessage 被调用过"。

**恢复**：`git diff`/`diff` 逐字节比对，`orchestrator.service.ts` 与 mutation
前完全一致（`IDENTICAL`）。恢复后重跑：

```
PASS orchestrator.wechat-channel.spec.ts   (14 passed)
PASS orchestrator.spec.ts + delegation/*   (87 passed)
PASS bot-reply-card.spec.ts                (17 passed)
PASS channel-capability-policy.spec.ts     (11 passed)
```

## 5. 飞书零影响论证

1. **静态**：`FeishuAdapter.sendCard()`（`feishu.adapter.ts:183-185`）委托给
   `sendRaw()`，成功时返回 `{success:true, messageId}`；失败时 `errorCode` 是
   `String(response.code)`——飞书开放平台错误码是数字（如 `"9499"`），永远不
   会等于字符串哨兵值 `"UNSUPPORTED_CHANNEL_CAPABILITY"`。`deliverCard()` 的
   降级判据是 `result.success === false && result.errorCode ===
   "UNSUPPORTED_CHANNEL_CAPABILITY"` 精确匹配，飞书任何失败路径都不会误触发
   降级重发（那种失败不该伪装成"已经用文本降级送达"）。
2. **动态**：[13] 用真实契约桩件断言飞书通道 `sendCard()` 成功后 `sentMessages`
   长度为 0；既有 `orchestrator.spec.ts`（51 用例，飞书路径为主）与
   `orchestrator.wechat-channel.spec.ts` [8]（飞书回归）全部保持绿，无一条
   飞书相关断言变化。
3. `sendConfirmationCard()` 的 `pendingCardSink` **不在** `deliverCard()` 覆盖
   范围——`bot.module.ts` 把它硬编码接到 `feishuAdapter.sendCard()`（未改
   动），高风险确认卡片流程在微信只读通道下本就不可达（`ChannelCapability
   Policy` 只读闸），不需要、也没有引入本次改动。

## 6. 自测结果

```
NODE_ENV=test LLM_PROVIDER=mock npx jest --config jest.config.ts src/modules/bot
  Test Suites: 16 passed, 16 total
  Tests:       191 passed, 191 total
```

包含：`orchestrator.wechat-channel.spec.ts`（14，含新增 [11]-[13]）、
`orchestrator.spec.ts`（51 飞书既有用例）、`channel-capability-policy.spec.ts`
（11，含新增 [9]-[10]）、`bot-reply-card.spec.ts`（17，含新增 [13]-[17]）、
delegation 全部相关 spec、wechat-lifestyle/riskgate 等其余 bot 模块既有 spec，
全部 passed，无回归。

`npx tsc --noEmit -p tsconfig.json`：0 错误。

未启真 AppModule/Postgres，未跑全量门禁（`run-tests.mjs` 由 leader 另行统筹，
未在后台起、未孤儿化）。

## 7. 改动文件清单

```
apps/api/src/modules/bot/orchestrator/bot-reply-card.ts               新增 cardToPlainText()
apps/api/src/modules/bot/orchestrator/bot-reply-card.spec.ts          新增单测 [13]-[17]
apps/api/src/modules/bot/orchestrator/orchestrator.service.ts         新增 deliverCard()，两处 sendCard 调用点改用它，
                                                                        handleCardAction() 委托分支补 isDelegationAllowedForChannel
apps/api/src/modules/bot/orchestrator/orchestrator.wechat-channel.spec.ts  新增 makeWechatRealisticAdapter() + 集成测试 [11]-[13]
apps/api/src/modules/bot/orchestrator/channel-capability-policy.spec.ts   新增 isDelegationAllowedForChannel() 单测 [9]-[10]
```

**未改动**：`channel-capability-policy.ts`（`isDelegationAllowedForChannel`
判据本体零改动）、`delegation-orchestrator.service.ts`（`findOpenSessionFor
Member` 零改动）、`handleMessageReceive()` 内两处既有 `delegationHooks`
调用点前置判断（原有代码逐字保留，只新增了不相关的 `deliverCard()` 调用与
`handleCardAction()` 里第三处判断）、`wechat.adapter.ts`/`feishu.adapter.ts`
（均只读未改）、`bot.module.ts`（未改）。

## 8. 不合并声明

本卡改动全部 commit 在 `feature/w2-wechat-readonly` 分支上，**未合并、未碰
`dev`**，留待 leader 复审。
