# DELIVERY-W1-P1FIX — W1 并发返修（回应 AUDIT-W1-SOL-RE.md FAIL(narrow) 判定的 3 个 P1）

对象：`AUDIT-W1-SOL-RE.md`（gpt-5.6-sol + sonnet 对抗复审）判定的 3 个新 P1（原 P0"轮询循环无自愈"已确认修复，不在本次返修范围内）。改动文件：

- `apps/api/src/modules/im-gateway/wechat/wechat-longpoll-worker.service.ts`
- `apps/api/src/modules/im-gateway/wechat/wechat-longpoll-worker.service.spec.ts`（新增 3 条 mutation 靶点测试）

---

## ① 3 个 P1 逐个改动

### P1-a：`onModuleDestroy()` 的 `release()` 无超时保护

**锚点**：原 `wechat-longpoll-worker.service.ts:169-177`（`onModuleDestroy()` 尾部裸 `Promise.all(...release()...catch...)`）。

**根因**：`release()`（`wechat-poll-lease.service.ts:59-67`）只是一次裸 TypeORM `.execute()`。全仓 grep `statement_timeout`/`query_timeout`/`idle_in_transaction_session_timeout` 零命中；`pg-pool.ts` 唯一相关的 `connectionTimeoutMillis` 只约束"从连接池取空闲连接"，对"连接已建立、正在等待已发出 SQL 响应"这种网络分区场景不生效。DB 故障时这次 UPDATE 的 Promise 既不 resolve 也不 reject，`.catch()` 拦不住永久 pending，`Promise.all` 永不完成，Nest shutdown hook 永久挂住（同 G65"shutdown 无超时 await"同类坑位）。

**改法**（现锚点：`wechat-longpoll-worker.service.ts:225-261` `releaseLeaseWithTimeout()`，`onModuleDestroy()` 第 222 行调用）：
- 新增可写实例字段 `releaseTimeoutMs = 5_000`（第 156 行，不走 DI，测试可覆写，同 `claimRetryBaseMs` 先例）。
- `releaseLeaseWithTimeout(bindingId)`：`Promise.race([release().then(() => "released"), timeout(releaseTimeoutMs) => Symbol])`。超时命中记 **WARN**（按任务书要求，非 sol 建议的 ERROR——90s TTL 本身就是兜底，未释放不是紧急故障）并放行；`timer.unref()` 保证这个计时器本身不阻塞进程退出；`finally` 里 `clearTimeout` 避免定时器泄漏。
- `onModuleDestroy()` 里把裸 `Promise.all(...release()...)` 换成 `Promise.all(bindingIds.map(id => this.releaseLeaseWithTimeout(id)))`。

**为什么不引新竞态**：`releaseLeaseWithTimeout` 是纯"给单次调用套超时"的包装，不改变 `release()` 本身的 DB 语义（仍然只清自己持有的租约，`WHERE pollerLeaseOwner = self`）；超时分支只是"提前放弃等待"，不会主动做任何写操作，也不会误伤其他 owner 的新租约——语义上等价于"这次没释放成功，退化到返修前最多等 90s TTL 的行为"，不会引入新的双抢占或状态不一致。

---

### P1-b：`consecutiveFailures` 在 claim 成功后无条件清零

**锚点**：原 `wechat-longpoll-worker.service.ts:264`（claim 成功分支）+ `287-289`（`transient_error` 分支未计数）。

**根因**：`claim()` 是"同 owner 可重入"（`wechat-poll-lease.service.ts:50` `pollerLeaseOwner = :ownerId` 恒放行续租）——只要不是被别的 owner 长期占用，claim 几乎总能成功。旧代码 claim 成功就清零，导致"claim 成功→下游（解密/API/dedup）持续抛错"这类最常见的真实故障模式下，`consecutiveFailures` 永远在 0/1 之间摆动，永远到不了 `LOUD_FAILURE_THRESHOLD=5`，"连续失败 5 次升级 ERROR"这条可观测性承诺只对"租约被长期占用"一种模式生效。

**改法**（现锚点见 `wechat-longpoll-worker.service.ts:344-409`）：
- 删除 claim 成功分支里的 `consecutiveFailures = 0`（原第 264 行），仅保留说明为何不在此处清零的注释（第 358-366 行）。
- `decision.kind === "ok"` 分支末尾（消息处理+游标推进都无异常之后，第 405-409 行）才 `consecutiveFailures = 0`——这是唯一真正证明"整轮迭代从 claim 到解密到 API 调用到消息处理全部健康"的位置。
- `decision.kind === "transient_error"` 分支（第 389-395 行）补上 `consecutiveFailures += 1`（此前完全不计数，微信 API 持续非 -14 错误同样会被"漏计"）。
- `decision.kind === "stale_token"` 分支保持不变（不增不减）：-14 是官方协议里的合法预期路径，不算失败，但也不作为"证明健康"的信号去清零，维持保守。

**为什么不引新竞态**：`consecutiveFailures` 是 `runLoop()` 内的局部闭包变量（`let consecutiveFailures = 0` 在函数顶部声明，第 335 行），只在单条循环自己的同步/await 链条内读写，从未跨循环共享或暴露给外部——调整"何时清零/递增"只是纯逻辑判断顺序的移动，不涉及任何新的共享可变状态或异步交叉写入，不可能引入并发问题。

---

### P1-c：`onModuleDestroy()` 同步清空 `activeLoops` 与在途 `reconcile()` 竞态

**锚点**：原 `onModuleDestroy()`（`wechat-longpoll-worker.service.ts:152-178`）+ `reconcile()`（`192-207`）。

**根因**：`reconcile()` 的 `find({status:'ACTIVE'})` 可能恰好卡在 SIGTERM 到达前一刻尚未返回；`onModuleDestroy()` 的 `clearInterval` 只能挡住*未来*的定时器触发，挡不住这次*已经在途*的调用。`find()` 返回后，`reconcile()` 拿着这份"过期"（`activeLoops` 已被清空，但 DB 里依然真 ACTIVE）的列表逐一判定"本进程无活跃循环"，对每一条重新 `startLoopFor()`，在关闭过程中复活未被任何 abort 信号关联的新循环。

**改法**（现锚点：`shuttingDown` 字段第 131-135 行；`onModuleDestroy()` 第 198-223 行；`reconcile()` 第 280-301 行）：
- 新增 `private shuttingDown = false`。
- `onModuleDestroy()` **第一行**（第 203 行）置位 `this.shuttingDown = true`——先于 `clearInterval`/`abort`/`activeLoops.clear()`/`release`，保证任何在途 `reconcile()` 一旦检查就能看到"正在关闭"。
- `reconcile()` 在 `find()` **调用前**（第 281-283 行，挡住"已经处于关闭状态才被触发"的情形）和 **`find()` 返回后**（第 285-292 行，挡住"关闭恰好发生在 find() 等待期间"的真正竞态窗口）都检查 `shuttingDown`，为真直接 `return`，不进入 for 循环、不调用 `startLoopFor()`。

**为什么不引新竞态**：`shuttingDown` 只从 `false→true` 单向翻转一次（`onModuleDestroy()` 只会被调用一次），是最简单的一次性哨兵标志，不存在"谁先谁后都可能错"的双向竞态；两处检查覆盖了 `reconcile()` 唯一的一个 `await`（`find()`）前后的两个时间点，`find()` 之后到 for 循环结束之间没有其它 `await`，因此不需要在循环内部再插入检查——这两个检查点已经完整覆盖了函数的整个可中断窗口。不改变 `clearInterval`/`abort`/`activeLoops.clear()`/`release` 原有顺序，只新增一个前置判断，不引入新的共享状态写入路径。

---

## ② mutation 双向证据（改坏→红，改回→绿）

方法：手工用 Edit 把对应修复临时改回"旧逻辑"（保留新增的 3 条测试不动），单独用 `-t` 过滤跑对应测试，确认失败（红）；再改回修复后的代码，跑该测试确认通过（绿）；最后跑全部 14 条 + 全部 8 个 spec 确认无回归。

### P1-a：release() 永不返回

- **红**（临时把 `onModuleDestroy()` 尾部改回裸 `Promise.all(...leaseService.release()...catch...)`，不套超时）：
  ```
  expect(received).toBe(expected)
  Expected: "destroyed"
  Received: Symbol(watchdog-timeout)
  Tests: 1 failed, 13 skipped, 14 total
  ```
  即 `onModuleDestroy()` 真的被 `HangingLeaseService.release()`（永不 resolve）卡死，1000ms watchdog 胜出，证明"无超时保护"确实会挂住优雅关闭。
- **绿**（改回 `releaseLeaseWithTimeout()`）：`Tests: 14 passed, 14 total`，日志可见 `优雅关闭释放绑定 ... 轮询租约超时(50ms)，放弃等待继续关闭流程...`，`onModuleDestroy()` 在 `releaseTimeoutMs`(测试覆写为 50ms) 后正常返回。

### P1-b：连续 5 次 claim 成功但下游持续抛错

- **红**（临时在 claim 成功分支重新加回 `consecutiveFailures = 0`，恢复旧 bug）：
  ```
  expect(received).toBeGreaterThan(expected)
  Expected: > 0
  Received:   0
  Tests: 1 failed, 13 skipped, 14 total
  ```
  日志可见计数被反复打回 1（`绑定 ... 轮询本轮失败（第 1 次 ...）` 连续出现 9 次，从未递增到 2），证明"claim 成功即清零"确实会让下游持续故障的计数永远摆动在 0/1，ERROR 告警永不触发。
- **绿**（移除临时加回的清零行，恢复修复后代码）：`Tests: 14 passed, 14 total`，日志可见 `第 1 次` → `第 2 次` → `第 3 次` → `第 4 次` 正常递增，ERROR 告警按预期触发（`loudCalls.length > 0` 断言通过）。

### P1-c：shutdown 与在途 reconcile() 竞态

- **红**（临时移除 `reconcile()` 里的两处 `shuttingDown` 检查，恢复旧逻辑）：
  ```
  expect(received).toBe(expected)
  Expected: 0
  Received: 19
  Tests: 1 failed, 13 skipped, 14 total
  ```
  `apiClient.calls.length` 从预期的 0 变成 19——精确复现"复活的循环真的在关闭过程中零延迟热循环发起了 19 次 `getUpdates()`"，证明这条竞态在移除守卫后确实可达、确实会复活未受控循环。（首次尝试未加测试侧安全网时，这条被复活的零延迟热循环甚至让整个 jest 进程无法自然退出，被外层 `timeout 150` 强杀——这本身就是这条竞态危害性的额外佐证；后续给测试加了 `finally` 块里的 `stopLoopFor()` 兜底清理，使 mutation 验证本身也能干净退出，不影响生产代码的修法。）
- **绿**（恢复两处 `shuttingDown` 检查）：`Tests: 14 passed, 14 total`，`apiClient.calls.length === 0`，复活未发生。

---

## ③ spec 验证结果（单文件命令 + 退出码）

命令模板（按任务要求，不跑全量门禁）：
```
cd apps/api && timeout 150 node --env-file="E:\Agent program\CMC_ERP\mediahub\.env" node_modules/jest/bin/jest.js --runInBand --config jest.config.ts <spec相对路径>
```

**本次改动核心 spec**（含 3 条新 mutation 测试，共 14 条）：
```
src/modules/im-gateway/wechat/wechat-longpoll-worker.service.spec.ts
Test Suites: 1 passed, 1 total
Tests:       14 passed, 14 total（原 11 条全绿 + 新增 3 条 mutation 靶点全绿）
EXIT=0
```

**W1 全部 8 个 spec 一并跑**（单条 jest 命令传 8 个路径，仍 `--runInBand`）：
```
src/modules/im-gateway/wechat/bot-token-cipher.spec.ts
src/modules/im-gateway/wechat/wechat-api.client.spec.ts
src/modules/im-gateway/wechat/wechat-binding.controller.spec.ts
src/modules/im-gateway/wechat/wechat-binding.service.spec.ts
src/modules/im-gateway/wechat/wechat-longpoll-policy.spec.ts
src/modules/im-gateway/wechat/wechat-longpoll-worker.service.spec.ts
src/modules/im-gateway/wechat/wechat-poll-lease.service.spec.ts
src/modules/im-gateway/wechat/wechat.adapter.spec.ts
Test Suites: 8 passed, 8 total
Tests:       86 passed, 86 total（返修前 83 条 + 本次新增 3 条）
EXIT=0
```

未跑全量门禁（按任务要求，避开与本卡无关的其它模块 hang）。

---

## ④ 架构债 + P2 nit 处置

### 只登记，不修（单实例部署当前不可达，多实例化前必须补）

- **f) `stopLoopFor()` 代际竞态**（abort → 同步删 map → 不等待旧 loop settle）：技术上真实存在（AUDIT-W1-SOL-RE.md sol 完整推演成立），但当前唯一调用点 `wechat-binding.service.ts:222-231` 的 `revoke()` 严格"先 REVOKED 再 stop"，复活的新循环第一次 `findOne()` 就会因非 ACTIVE 立即退出，走不到 `claim()`/`getUpdates()`。本次未改动 `stopLoopFor()`。**留给 leader 登记 G 号，多实例部署前或任何新增"不先动 status 就调用 stopLoopFor"的调用点之前必须修**（修法：map 存 `{controller, generationId}`，`finally` 只删自己那一代；`stopLoopFor()` 等待对应 `runLoop()` 真正 settle 后再返回）。
- **g) 租约无 fencing token**：当前单实例部署下没有第二个 owner 能利用"单轮迭代可能超过 90s TTL"这个窗口，纯理论风险。本次未改动 `claim()`/`release()` 的租约模型。**留给 leader 登记 G 号，多实例化前必须补**（版本号 + 写操作校验，或给 `getUpdates()` 加硬超时保证物理上不可能超 TTL）。

### P2 nit 处置

- **d) `sleep()` 正常完成不移除 abort listener——已顺手修**（`wechat-longpoll-worker.service.ts:98-121`）：判断低风险且改动量小（几行），用具名 `onAbort` 函数替代匿名箭头函数，两条完成路径（正常到点 `setTimeout` 回调 / 被 abort）都显式 `removeEventListener`，保证监听器数量不随失败次数增长。全部 14 条 worker spec 测试（含大量重试场景）验证通过，无回归。
- **e) jitter 无指数增长——未修，仅登记**：判断这项改动会牵涉退避策略的整体行为（改变重试频率/负载曲线），且当前 50 条量级绑定不构成阻塞（sol 原判定"P2，不阻塞本次量级下的合并"），贸然改动退避公式的风险/收益比不如前三个 P1 明确，按任务"你判断，别硬塞"的授权选择不动，留给 leader 登记为技术债（有上限指数退避 + full jitter，可复用已修复的 `consecutiveFailures` 作为退避倍数输入）。

---

## ⑤ 确认没有弱化任何现有断言

- 3 个 P1 修复：均为纯新增逻辑（超时包装函数、计数器清零时机调整、一个哨兵标志+两处前置 return），未删除/放宽/注释掉任何原有代码分支或断言。
- P2 nit（sleep listener）修复：改动局限于 `sleep()` 内部实现细节，对外行为（"到点 resolve 或被 abort 后 resolve"）完全不变，不影响任何依赖 `sleep()` 语义的现有测试。
- spec 文件：原有 11 条测试**一字未改**（未修改任何 `expect(...)` 断言、未删除任何用例、未放宽任何数值容差），只在文件末尾新增一个独立的 `describe` 块（3 条新测试）。P1-c 新测试为了让 mutation 验证本身能安全收尾，在 `finally` 里加了 `stopLoopFor()` 清理，这只影响 mutation 手工验证阶段的资源回收，不影响该测试在修复后代码下的断言强度（`expect(apiClient.calls.length).toBe(0)`，严格相等，不是宽松的 `toBeLessThan` 之类弱化写法）。
- P1-a/P1-b 新测试断言同样是精确值/明确阈值（`toBe("destroyed")`、`toBeGreaterThan(0)` 配合"旧逻辑下这个值恒为 0"的红证据），不是模糊断言。

---

## 结论摘要

3 个 P1 全部修复并各自完成 mutation 红/绿双向证据：
- **P1-a**（`onModuleDestroy` release 无超时）：已修，红/绿证据齐全。
- **P1-b**（`consecutiveFailures` 错误清零）：已修，红/绿证据齐全。
- **P1-c**（`onModuleDestroy` 与在途 `reconcile()` 竞态）：已修，红/绿证据齐全（红证据阶段额外发现该竞态会导致复活的循环使 jest 进程无法自然退出，已在测试侧加安全网，不影响生产代码修法本身）。

相关 spec 单文件 `EXIT=0`（14/14），W1 全部 8 个 spec 一并跑 `EXIT=0`（86/86，无回归）。2 个架构债（`stopLoopFor` 代际竞态、lease 缺 fencing token）按任务要求只登记不修，留 leader 登记 G 号。2 个 P2 nit 中，`sleep()` listener 泄漏已顺手修（低风险、小改动），jitter 无指数增长判断不顺手，只登记未修。未弱化任何现有断言。没有验不成的项目。
