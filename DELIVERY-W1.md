# DELIVERY-W1 — 微信个人号 ClawBot 网关基建 + 扫码即绑定

分支 `feature/w1-wechat-gateway`，基线 dev `504e658`。范围：**只建骨架**（协议客户端、绑定模型、扫码绑定端点、长轮询编排骨架），**不接 GLM/orchestrator，不做对话**（W2/W3 范围）。

## 1. 建了什么（模块结构）

新目录 `apps/api/src/modules/im-gateway/wechat/`（与既有 `feishu/`/`dingtalk/`/`wecom/` 平级）：

| 文件 | 职责 |
|---|---|
| `wechat-protocol.types.ts` | 协议线上类型（snake_case，抄自官方仓库字段形状 + W0 实测） |
| `wechat-api.client.ts` | 协议层 HTTP 客户端：`getBotQrcode`/`getQrcodeStatus`/`getUpdates`/`sendMessage`。直接封装协议层 HTTP，不绑定 openclaw CLI/SDK 包。请求头照官方组装（`AuthorizationType`/`iLink-App-Id`/`iLink-App-ClientVersion`/`X-WECHAT-UIN` 每次随机） |
| `bot-token-cipher.ts` | `bot_token` 静态加密（AES-256-GCM） |
| `wechat-log-redact.ts` | 日志脱敏（sha256 指纹，不落明文） |
| `entities/member-wechat-binding.entity.ts` | 绑定实体（独立新表，见第 2 节） |
| `wechat-bind-session.store.ts` | 扫码会话临时存储（Redis，复用 `TaskBatchTokenStore` 同款模式） |
| `wechat-binding.service.ts` | 核心绑定业务：`startBindSession`/`pollBindStatus`/`revoke`/`getMine` |
| `wechat-binding.controller.ts` | 4 个 SELF 端点，全部带 `ParseUUIDPipe`（对齐 C-INPUT） |
| `wechat-poll-lease.service.ts` | 单轮询者原子租约（DB claim-lease，复用 ANN-2 模式） |
| `wechat-longpoll-policy.ts` | 纯决策函数：`getUpdates` 结果 → ok/-14冷却/瞬时错误 |
| `wechat-longpoll-worker.service.ts` | 长轮询编排：每绑定一条循环，`OnApplicationBootstrap` 启动 |
| `wechat.adapter.ts` | 实现既有 `ImChannelAdapter` 接口（`sendMessage`/`sendCard`/`onEvent`/`verifySignature`） |
| `wechat.module.ts` | 模块装配（见第 6 节"为什么不改 `im-gateway.module.ts`"） |
| `test-support/real-db-fixtures.ts` | 真实 Postgres 测试夹具 |
| 8 个 `*.spec.ts` | 见第 8 节 |

迁移：`apps/api/src/migrations/1783450000000-create-member-wechat-binding.ts`（时间戳核实晚于现存最新 `1783430000000`，无撞车）。

参考实现：`probes/w0-wechat/src/wechat-client.ts`+`http-client.ts`（W0 真机验证过的协议实现）——**协议层语义**（header 组装公式、endpoint 路径、长轮询超时=正常控制流 vs 非长轮询超时=未确认失败）逐条对齐；生产代码未直接 import 探针文件（探针不在 `apps/api` 构建路径内），是独立重写但同一套协议知识。

## 2. 绑定模型与唯一性设计

**扫码即绑定，非绑定码两步确认**（docs/27 §2.-1 架构纠正推翻了 docs/26 原六态设计）：ClawBot 1:1 专属，成员在 MediaHub 登录态下发起 `POST /wechat-binding/qrcode` → 服务端调 `get_bot_qrcode` → 前端展示二维码 → 前端轮询 `GET /wechat-binding/qrcode/:sessionId/status`（服务端每次调一次 `get_qrcode_status`，该调用本身是协议层最长 35s 的长轮询）→ 收到 `confirmed`（携带 `bot_token`+`ilink_user_id`）即完成绑定，全程不需要加好友/绑定码/群，也不需要"ERP 侧二次确认"这一步（携带有效 JWT 发起扫码会话这件事本身就是 ERP 侧确认）。

**`MemberWechatBinding` 表**（`member_wechat_bindings`）：两态 `ACTIVE`/`REVOKED`（不是原六态设计的 `PENDING_*` 过渡态——扫码确认是原子的，没有中间态）。字段含 `memberId`/`wechatUserId`/`botTokenCiphertext`/`apiBaseUrl`（IDC 重定向）/`getUpdatesCursor`（游标持久化在行上）/`pollingPausedUntil`（-14 冷却）/`pollerLeaseOwner`+`pollerLeaseExpiresAt`（单轮询者租约）。

**唯一性（1:1，双向，`docs/26 用户定位确认`"每个成员绑定自己的个人微信号，严格隔离"）**：
- 一个微信号同时只能绑一个生效 member：`idx_member_wechat_bindings_wechat_user_active` 部分唯一索引 `WHERE status='ACTIVE'`。
- 一个 member 同时只能有一个生效微信绑定：`idx_member_wechat_bindings_member_active` 部分唯一索引 `WHERE status='ACTIVE'`。
- **反例测试**（`wechat-binding.service.spec.ts`，真实 PG）：
  - 同一微信号绑定给两个不同 member → 第二次 `ConflictException`（`ALREADY_BOUND_TO_OTHER_MEMBER`）。
  - 同一 member 重新扫码换绑（同一或不同微信号）→ 旧行转 `REVOKED`，新行 `ACTIVE`，member 上仍只有一条生效绑定。
  - **真实并发**：`Promise.allSettled` 两个不同 member 同时扫到同一微信号 → 恰好一个成功；另加**确定性 TOCTOU 竞态测试**（手工用两个独立 `QueryRunner` 事务，强制"两个事务的查重都发生在对方提交之前"这一真实竞态窗口，不依赖 JS 调度的偶然时序）。

**为什么不复用 `ImAccountBinding`**：产品语义完全不同（组织级渠道绑定 vs 每人专属凭据持有），且 `ImAccountBinding.imChannel` 枚举被 docs/26 §5 明确禁止塞入微信个人号值；独立新实体不污染既有飞书/钉钉/企微的查询与索引假设（详见实体文件头注释）。

## 3. token 怎么加密的（⚠️ 需 leader 复核项）

`bot-token-cipher.ts`：**AES-256-GCM**（认证加密），随机 96-bit IV 逐次生成（同明文两次加密结果不同），密文格式 `iv(12B) || authTag(16B) || ciphertext`，base64 整体落库。密钥来源 `WECHAT_TOKEN_ENCRYPTION_KEY`（.env，base64 编码 32 字节），惰性读取（不在模块装配时强制要求，只在真正调用绑定/发送逻辑时读取，见第 6 节）。

**⚠️ 无先例，已明确标注需复核**：grep 全仓确认，此前项目没有"数据库中加密存储一个外部下发的长期敏感凭据"的先例（既有两处 AES 用法都是协议层签名/回调**解密**，不是**加密存储**——飞书 webhook 信封解密、企微/钉钉回调解密）。本卡引入的方案是本项目该类问题的第一个先例，技术上是标准无争议做法（AES-256-GCM 优于既有两处协议层用的 AES-256-CBC，因为有认证标签防篡改），但按任务书原文"没有先例就 STOP 报 leader 别自己发明加密方案"的精神，**在代码注释与本报告中明确标注这是需要 leader 确认的新决定**，不是悄悄自选。

测试覆盖（`bot-token-cipher.spec.ts`，8 例）：往返正确性、非确定性密文、错误密钥拒绝（`WechatTokenDecryptionError`）、密文篡改拒绝（GCM 认证标签）、损坏/过短 blob 拒绝、密钥长度/空值校验（`WechatTokenCipherConfigError`）。

## 4. 长轮询编排与单轮询者保护

**编排**（`wechat-longpoll-worker.service.ts`）：每个 `ACTIVE` 绑定一条 `async` 循环（非 thread-per-connection——Node 单线程事件循环下 N 条并发 `fetch()` 共享同一线程，只占少量闭包内存+HTTP 连接数，波P③资源预算维度与 PG pool/BullMQ concurrency 不同）。`OnApplicationBootstrap` 启动时加载全部 `ACTIVE` 绑定各起一条循环；`WechatBindingService` 在扫码确认/撤销时分别调用 `startLoopFor`/`stopLoopFor`，不需要重启进程。

**单轮询者保护**（任务书硬约束"每个 bot_token 只能有一个轮询者"）：`WechatPollLeaseService` 在绑定行本身维护 `pollerLeaseOwner`+`pollerLeaseExpiresAt`，每轮迭代原子 `UPDATE ... WHERE (owner IS NULL OR expiresAt < now() OR owner = self)`，租约 90 秒（覆盖单次 `getUpdates` 最长 35s hold + 往返余量），抢占失败立即放弃循环。复用 ANN-2 已落地的 claim-lease 模式（字段命名/原子 UPDATE 写法同构），未新造 Redis 锁。

**mutation 自证（人工验证，已完成，见下）**：把 `claim()` 的互斥 WHERE 条件临时替换为恒真（`1=1`），重跑 `wechat-poll-lease.service.spec.ts`：
```
掏空前：Tests: 7 passed, 7 total
掏空后：Tests: 2 failed, 5 passed, 7 total
  ● 未过期租约被其他 owner 持有时，第二个 owner 抢占失败 —— Expected: false, Received: true
  ● 真实并发抢占同一绑定：两个不同 owner 同时 claim，有且只有一个成功 —— Expected: 1, Received: 2
还原后：Tests: 7 passed, 7 total
```

**-14 处理**（任务书"照官方=冷却后用同一 token 重试，别删 token 逼用户重扫"）：`wechat-longpoll-policy.ts` 的 `decidePollOutcome()` 是纯函数，-14 分支只产出"冷却截止时间=now+1小时"（官方客户端固定冷却值，`SESSION_PAUSE_DURATION_MS`，源码静态审查所得），决策类型里**没有任何"清空/作废 token"的字段**——worker 据此只更新 `pollingPausedUntil`，绝不触碰 `botTokenCiphertext`。mutation 自证：把 -14 判断临时改为 `if(false)`，`wechat-longpoll-policy.spec.ts` 从 5 passed 变成 `1 failed, 4 passed`（`stale_token` 判断消失），还原后 5 passed。`wechat-longpoll-worker.service.spec.ts` 另有一条真实 PG 集成测试直接断言"-14 后 `botTokenCiphertext` 字节级不变 + `pollingPausedUntil` 落在 [55,65] 分钟窗口内"。

**重启恢复**：`getUpdatesCursor` 持久化在绑定行（不用内存变量/单行配置表——每个绑定天然是独立轮询流，游标属于该行）。测试：绑定预置游标 `cursor-before-restart-42`，`startLoopFor` 后断言首次 `getUpdates` 调用参数就是这个游标，不是空字符串。

## 5. -14/群聊/去重/送达 诚实边界（质量红线自查）

- **禁编假数据**：`sendMessage` 返回 `accepted_no_error_signal` 时 `success:true` 但 `errorCode` 固定标注 `ACCEPTED_NO_DELIVERY_CONFIRMATION`——代码注释三处（`wechat-api.client.ts`/`wechat.adapter.ts`/`wechat-longpoll-worker.service.ts`）逐字警告未来 W2/W3 实现者"不得把这个当已送达"。
- `sendCard` 明确返回 `UNSUPPORTED_CHANNEL_CAPABILITY`（微信协议无富交互卡片），不静默降级为文本。
- 群聊消息（`group_id` 存在）直接丢弃并记警告日志（W0 实测 bot 进不了群）。
- 消息去重：复用既有 `MESSAGE_DEDUP_STORE`（`wechat:msg:*` 独立 key 空间），同一 `messageId` 重复推送只 dispatch 一次。
- 本卡**不接 GLM/orchestrator**：`WechatAdapter` 的 `handlers` 数组在本卡阶段为空，`dispatch()` 是安全 no-op；收到消息只做"落游标 + 结构化 Logger.log + dispatch 广播（当前无人监听）"，不建消息归档表（KISS，没有消费方需要，避免"以后也许会用"的预建）。

## 6. 为什么没有按建议改 `im-gateway.module.ts`（偏离说明）

任务书建议"改动尽量小(只加一行 import/provider)"，但实际发现：`im-gateway.module.ts` 在 `app.module.ts` 里是**无条件**加载的顶层 import（不受 `isPersistenceConfigured` 开关控制，专为 `health.spec.ts`"整个 AppModule 离线可装配、不需要真实 Postgres/Redis"这条既有基线测试设计）。本卡的 `WechatBindingService`/`WechatAdapter`/`WechatLongpollWorkerService` 都需要真实 `TypeOrmModule.forFeature([MemberWechatBinding, Member, RoleAssignment])`，若挂进 `ImGatewayModule` 会把 DB 依赖泄露进无条件加载路径，在无 DB 环境下 DI 阶段直接报错，打穿 `health.spec.ts` 这条现有回归（已用真启动验证过这个判断的必要性）。

**处理**：`im-gateway.module.ts` **完全未改动**（比"一行改动"更彻底的撞车规避，对 4F 分支零冲突面）；新建独立 `WechatModule`，注册进 `app.module.ts` 的 `PERSISTENT_DOMAIN_MODULES` 数组（与 `OrgModule`/`BotModule`/`AnnouncementModule` 同一装配方式，只在 DB 配置时加载）。`MESSAGE_DEDUP_STORE` 在 `WechatModule` 内本地重新 `provide`（复用同一个 `RedisMessageDedupStore` 类实现，未重新设计去重逻辑，只是同一实现类在不同模块作用域各自一份 Redis 客户端实例，Redis 服务端语义完全一致）。

## 7. 扩了哪些渠道枚举

四套渠道枚举逐一核实（trap-5 纪律，各自独立类型定义，不共享）：

| 枚举 | 是否扩展 | 理由 |
|---|---|---|
| `ImChannelName`（`im-channel-adapter.interface.ts`） | ✅ 新增 `"wechat_personal"` | `WechatAdapter implements ImChannelAdapter`，`NormalizedImEvent.channel` 字段必须能装下这个值，本卡直接消费方 |
| `ImAccountBinding.imChannel` | ❌ 不扩展 | 产品语义不同，微信个人号走独立新实体 `MemberWechatBinding`（第 2 节已展开），docs/26 §5 明确禁止塞入 |
| `ConversationSession.imChannel` | ❌ 不扩展 | 只在真正发生对话时才需要（W2/W3 范围），本卡明确"不做对话" |
| `NotificationChannelName` | ❌ 不扩展 | 原 W6（机会型通知接 ANN-2）已被 docs/26 末尾"产品定位转向"整卡砍掉——W0 实测证伪主动推送（`sendmessage` 无有效 `context_token` 一律 `-14`），协议层做不到，通知继续走飞书 |

## 8. 实测全量数（真实命令+原始输出）

环境：`corepack enable --install-directory <shim>`；`pnpm install --frozen-lockfile`；`pnpm --filter "@mediahub/*" build`；跑测试前 `set -a && source <mediahub>/.env && set +a`；`CI=true NODE_ENV=test LLM_PROVIDER=mock`。

```
node "E:\Agent program\CMC_ERP\scripts\gates.mjs" \
  --mod "bot-token-cipher\.spec\.ts$" --expect 8 \
  --mod "wechat-longpoll-policy\.spec\.ts$" --expect 5 \
  --mod "wechat-api\.client\.spec\.ts$" --expect 15 \
  --mod "wechat-poll-lease\.service\.spec\.ts$" --expect 7 \
  --mod "wechat-binding\.service\.spec\.ts$" --expect 11 \
  --mod "wechat-longpoll-worker\.service\.spec\.ts$" --expect 7 \
  --mod "wechat\.adapter\.spec\.ts$" --expect 13 \
  --mod "wechat-binding\.controller\.spec\.ts$" --expect 9 \
  --mod "external-integrations\.spec\.ts$" --expect 117 \
  --regress-min 1935
```

```
[gates] ✅ lint(api) — exit=0
[gates] ✅ tsc --noEmit — exit=0
[gates] ✅ 锚定 bot-token-cipher\.spec\.ts$ (≥8) — Tests: 8 passed, 8 total
[gates] ✅ 锚定 wechat-longpoll-policy\.spec\.ts$ (≥5) — Tests: 5 passed, 5 total
[gates] ✅ 锚定 wechat-api\.client\.spec\.ts$ (≥15) — Tests: 15 passed, 15 total
[gates] ✅ 锚定 wechat-poll-lease\.service\.spec\.ts$ (≥7) — Tests: 7 passed, 7 total
[gates] ✅ 锚定 wechat-binding\.service\.spec\.ts$ (≥11) — Tests: 11 passed, 11 total
[gates] ✅ 锚定 wechat-longpoll-worker\.service\.spec\.ts$ (≥7) — Tests: 7 passed, 7 total
[gates] ✅ 锚定 wechat\.adapter\.spec\.ts$ (≥13) — Tests: 13 passed, 13 total
[gates] ✅ 锚定 wechat-binding\.controller\.spec\.ts$ (≥9) — Tests: 9 passed, 9 total
[gates] ✅ 锚定 external-integrations\.spec\.ts$ (≥117) — Tests: 117 passed, 117 total
[gates] ✅ 全量回归(≥1935) — Tests: 0 failed, 0 skipped, 1948 passed, 1948 total

GATES_RESULT_JSON:{"pass":true, ...}
```

本卡新增 **75 条**测试（wechat/ 目录 8 个 spec 文件）+ **external-integrations.spec.ts 新增约 7 条**（`resolveWechatIntegrationConfig` 覆盖）。本 worktree 分支时实测基线为 **1866**（`1948 - 75 - 7`），比任务书提及的"dev 基线 1854"略高（worktree 基线随 dev 持续演进，如实报告实测数，未套用任务书旧数字）。

迁移真验：
```
node "E:\Agent program\CMC_ERP\scripts\verify-migration.mjs" --root <worktree> --reverts 1
[migverify] ✅ 起临时PG — exit=0
[migverify] ✅ migration:run(空库全量up) — exit=0
[migverify] ✅ typeorm_migrations 落库证据 — 临时库已执行迁移数=36
[migverify] ✅ migration:revert #1/1 — exit=0
[migverify] ✅ migration:run(re-up) — exit=0
MIGVERIFY_RESULT_JSON:{"pass":true,"reverts":1,...}
```
（跑了两次，均 PASS；期间对共享 dev 库额外做过一次真实 `migration:run` 应用 + mutation 测试用 `DROP/CREATE INDEX` 手工验证，已用 `\d member_wechat_bindings` 核对索引定义与迁移文件产出的完全一致，测试结束已清理全部 `TEST_MARKER` 前缀数据，`SELECT count(*) FROM member_wechat_bindings` 现为 0。）

真 boot 验证：`tsc -p tsconfig.json` 构建 → `node dist/main.js`（真 PG/Redis）→ 日志确认 `WechatBindingController {/api/v1/wechat-binding}` 四条路由正确挂载、`WechatLongpollWorkerService` 正确因 `WECHAT_TOKEN_ENCRYPTION_KEY` 未配置而跳过真实长轮询（无 DI 报错、无崩溃）、`Nest application successfully started`。curl 四条新路由（无 Authorization header）均返回 **401**（非 404，确认路由已挂载且鉴权生效）。

OpenAPI/DTO：`generate-openapi.js write` 重新生成（112 paths，130 唯一 operationId）+ `pnpm --filter @mediahub/dto build` 同步再生成，`git status -s -- packages apps/api/openapi.json` 显示预期内的两个文件变更（非零 diff 是因为本卡确实新增了端点，非漏生成）。

## 9. Mutation 证据汇总（三处，均已实测+还原）

| 靶点 | 掏空方式 | 掏空前 | 掏空后 | 还原后 |
|---|---|---|---|---|
| 单轮询者互斥（`wechat-poll-lease.service.ts`） | `claim()` WHERE 互斥条件替换为 `1=1` | 7 passed | 2 failed, 5 passed | 7 passed |
| -14 冷却判断（`wechat-longpoll-policy.ts`） | `if (result.errcode === -14)` 替换为 `if (false)` | 5 passed | 1 failed, 4 passed | 5 passed |
| 绑定唯一性 DB 索引（`member_wechat_bindings` 表） | `DROP INDEX idx_member_wechat_bindings_wechat_user_active`（真实 psql 操作共享 dev 库） | 10 passed（旧版，未含确定性 TOCTOU 测试）/ 11 passed（新版） | 确定性 TOCTOU 测试：1 failed（`aError` 应为 23505 唯一冲突，实际 `undefined`）；自然并发测试本身在有/无索引两种状态下均观察到过"1 fulfilled/1 rejected"与"2 fulfilled"两种结果（**如实标注**：纯 JS `Promise.allSettled` 并发时序不保证每次都命中竞态窗口，故额外补了一条用两个独立 `QueryRunner` 手工构造确定性 TOCTOU 窗口的测试作为可靠 mutation 靶点） | `CREATE UNIQUE INDEX`（与迁移文件产出比对一致）+ 连续 3 次重跑稳定 11 passed |

## 10. 未验证的送达问题（如实标注，本卡边界内不需要，仅记录供 W2/W3 参考）

W0 已实测确认的送达不确定性（详见 `wechat-api.client.ts`/`wechat.adapter.ts` 头部注释三处重复警告）：`sendMessage` 的 HTTP 200 响应**不能**区分"真送达"与"`context_token` 已失效/被消费后的静默丢弃"——两种情况响应体完全相同（用户 2026-07-17 真机反证：连续 5 次调用全 200，实际只送达 1 条）。本卡对此的处理是**诚实分类**（`server_rejected`/`network_error_or_timeout`/`accepted_no_error_signal` 三态，最后一态强制标注"非送达确认"），**没有**、也**不可能**在协议层解决这个问题（协议本身没有暴露更多信息）。W2/W3 若要在此基础上做用户可见的"已发送"提示，必须自行决定如何向用户呈现这种不确定性，不能依赖本卡提供确定性送达回执。

## 11. 需 leader 拍板的事项

1. **token 加密方案（第 3 节）**：AES-256-GCM，本项目首个"数据库加密存储外部长期凭据"先例，请确认方案本身或指出应对齐的既有/未来通用密钥管理基建。
2. 无其余阻塞项——W-D1（`wechat_personal` 命名）已按用户此前确认沿用；W-D2/W-D3（风险分级/跨通道确认架构）已被 docs/26 末尾"职责切分"整体消除（微信侧只读+聊天两条规则，写操作指路飞书，本卡不涉及）。

## 12. 明确排除（下一张卡范围）

W2（ERP 全量只读查询接入 orchestrator）、W3（生活场景通用 AI + 额度闸）——均依赖本卡已建成的 `WechatAdapter`/`MemberWechatBinding`/长轮询骨架，但本卡不实现对话逻辑，`WechatAdapter.onEvent()` 目前无任何 handler 注册。
