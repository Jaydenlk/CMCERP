# Task 4E 独立对抗审计

## 结论

**PASS**

- 审计头：`4b7fefa7b4c4aa264106bafacfc660e628ac3a26`
- 基线：`dev@7ee8f0cde2b92cd1eba4b4ab30465cee228710fe`
- Critical / Important / Minor：**0 / 0 / 0**
- 审计者与实现者不同；本审计未修改生产代码。
- 审计期间曾发现计划仍保留 provisional 门禁值；leader 已在同轮从文档源头修正。复读确认当前计划为 `--expect 481 --regress-min 1678`，执行状态锚定 `4b7fefa`，旧 provisional/active/pending 残留为 0，因此该 Important 已关闭，不计为开放问题。

## 独立门禁原始证据

锚定：`Tests:       481 passed, 481 total`

回归：`Tests:       1678 passed, 1678 total`

Lint：`exit=0`

严格 TypeScript：`exit=0`

残留：`ResendSdkClient=0`，`notify@example.com=0`（生产扫描），active `it/test/describe.skip|todo=0`。

```text
GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\wt\\system-agent-task4e","steps":[{"name":"lint(api)","pass":true,"key":"exit=0"},{"name":"tsc --noEmit","pass":true,"key":"exit=0"},{"name":"锚定 (notification(-delivery-(contracts|protocol|persistence)|-required-delivery-(store|recovery))?|email-channel|external-integrations|task-sync-(incident(\\.integration|-notification-migration)?|outbox-(store|worker)|reconciliation-persistence))\\.spec\\.ts$ (≥481)","pass":true,"key":"Tests:       481 passed, 481 total"},{"name":"全量回归(≥1678)","pass":true,"key":"Tests:       1678 passed, 1678 total"},{"name":"残留扫描 \"ResendSdkClient\"","pass":true,"key":"0 命中"},{"name":"残留扫描 \"notify@example.com\"","pass":true,"key":"0 命中"}]}
```

## 迁移与 schema 原始证据

- 临时空库执行迁移数：29。
- 完整链：空库全量 up → revert #1/2 → revert #2/2 → re-up，全部退出码 0。
- `178333` 人工核对：down 先拒绝有历史的降级，再按索引/约束/列/类型的依赖逆序删除；状态枚举与触发枚举均以新类型转换后再替换 canonical 类型；无 `ALTER TYPE ... ADD VALUE`。
- `178334` 人工核对：down 先删 partial index，再删 marker 列。
- `uuid_generate_v4`、重复 canonical enum 创建未发现。
- `SyncIncident`、`NotificationRecord`、`SyncOutbox` 均由既有 `ALL_ENTITIES` 单一清单覆盖；真实启动无 entity metadata 错误。

```text
MIGVERIFY_RESULT_JSON:{"pass":true,"reverts":2,"steps":[{"name":"起临时PG(mediahub-migverify-13492 @9183)","pass":true,"key":"exit=0"},{"name":"等待PG就绪","pass":true,"key":"pg_isready ×2 连续通过"},{"name":"migration:run(空库全量up)","pass":true,"key":"exit=0"},{"name":"typeorm_migrations 落库证据","pass":true,"key":"临时库已执行迁移数=29"},{"name":"migration:revert #1/2","pass":true,"key":"exit=0"},{"name":"migration:revert #2/2","pass":true,"key":"exit=0"},{"name":"migration:run(re-up)","pass":true,"key":"exit=0"}]}
```

```text
TASK_SYNC_SCHEMA_PARITY_RESULT_JSON:{"pass":true,"allUpQueries":90,"allDownQueries":90,"taskSyncQueries":[]}
UNSAFE_ENUM_SCAN=0
```

## 真实构建与启动

- `pnpm --filter api build`：PASS。
- 启动 `apps/api/dist/main.js`，使用项目 `.env` 中的真实本地数据库/Redis及外部凭证，并显式选择 `LLM_PROVIDER=glm` 与文档锁定的 GLM OpenAI-compatible endpoint mode；未使用 mock/replay provider。
- `GET /health`：HTTP 200。
- `POST /api/v1/webhooks/resend/events`（合法结构、故意无效 Svix 签名）：HTTP 403，确认命中签名逻辑而非 404。
- `Nest application successfully started`：存在。
- `Nest can't resolve dependencies` / `Entity metadata ... not found`：0。

## 专项对抗检查

1. **普通 fallback 未被广播化：PASS。** `deliverFallback()` 按规则顺序选择首个可用通道后立即返回；仅保留既有 SMS→email fallback。`all_required` 只能接受精确 `['feishu','email']`。
2. **persist-before-send：PASS。** fallback 先保存 pending 再发送；required delivery 在同一短事务中先落两条 durable row，提交后 executor 才 claim/HTTP。真实 PG/HTTP 测试在 provider release 前观测到两条 processing 行。
3. **crash-before-send：PASS。** 未发送的 pending required row 被 bounded recovery 的 `listDue()` 重新执行；没有永久 pending 窗口。
4. **crash-after-effect：PASS。** timeout/socket-loss/进程崩溃保留 processing lease；到期后仅在 provider idempotency window 内复用同一 43 字符 key。真实本地 HTTP ledger 断言两次请求仍只有一个 provider effect。
5. **fencing 与第五次 claim：PASS。** claim 使用 `FOR UPDATE SKIP LOCKED`、UUID owner、owner-CAS settlement；数据库与 store 均限制 0–4 次，第四次到期终止，attempt 5 为 no-op/数据库拒绝。
6. **provider window：PASS。** Feishu 3600 秒、Resend 86400 秒；判断使用 PostgreSQL `clock_timestamp()` 与 persisted `firstClaimedAt`，并预留完整 send timeout。窗口外写入 `delivery_outcome_unknown`，不再制造外部 effect。
7. **recovery 不重入且有界：PASS。** 单 active promise；每 tick recover 一个有界页，执行上限 `min(batchSize*10,1000)`；shutdown 停止新 tick 并等待 active。
8. **双通道互不短路：PASS。** 两条记录先同时持久化，执行使用 `Promise.allSettled`；缺 target/config 或单侧 provider 拒绝只结算对应行。
9. **key 与状态真实性：PASS。** delivery key 为 `<incident>/<phase>/<member>/<channel>`；provider key 为 SHA-256 base64url 43 字符；Feishu 同步成功只写 `sent`，未伪称 `delivered`。
10. **敏感信息边界：PASS。** incident summary 只接受闭合集合事实；terminal sink 不读取 desired document/body；provider body、Authorization/API key/token/secret 不入库不入日志；provider message ID 经过白名单过滤。
11. **时间/随机依赖：PASS。** durable lifecycle/recovery/marker 时间均来自 PostgreSQL；owner UUID 可在 executor 测试注入。普通免打扰时间仍通过既有 `now` 注入覆盖窗口两侧。
12. **HTTP 事务边界：PASS。** HTTP 只存在于 typed Feishu/Resend client；required store 的事务只执行 INSERT/SELECT/commit，无 transaction 跨 HTTP。
13. **incident 幂等与恢复：PASS。** 重复 open 保留首见事实/稳定 audience 并 repair 缺失 delivery；recovered repair 缺失 recovered-phase delivery；resolved 不 reopen。
14. **收件人并集：PASS。** task 为 creator ∪ confirmed invitee/claimant ∪ editors，统一 active 过滤；system 为 current system_admin ∪ active chair，统一 active 过滤；recovery 使用 persisted `affectedMemberIds`。
15. **terminal sink 必填：PASS。** dynamic module 对 executor/sink token 均 fail-closed；无 optional/no-op sink。failed settlement、第四次 lease terminal 与 bounded missed scan 均接入；marker 仅在 incident 与 logical delivery durable ensure 后以 PostgreSQL 时钟 CAS 写入。
16. **弱断言/只靠 mock：PASS。** 锚定套件独立运行真实 PostgreSQL、Redis、BullMQ 与本地 HTTP wire server；关键测试断言数据库状态、请求 method/path/header/body、相同 provider key、effect 计数、owner fencing、marker 时序及反例。测试 double 只用于端口单元边界，关键存储/协议/崩溃链均有真实依赖验收。
17. **越界改动：PASS。** `7ee8f0c..4b7fefa` 的 57 个文件均落在 Task 4E 的 typed config、迁移、notification、TaskSync incident/sink 与相邻消费者编译修复范围；未发现未披露业务域改动。
18. **直接配置与旧 SDK：PASS。** 外部调用由 typed env resolver/factory 组装；无空 key、假 base URL 或 `notify@example.com` 生产默认；动态 Resend SDK 已删除，生产新增 mock/replay 为 0。

## 开放问题

无。

## 外部验收边界

本审计的本地 HTTP servers 是真实 socket/wire-contract 验证，不是 Jest mock，也没有触发真实外部副作用；它们证明了 method/path/header/body、失败分类、幂等 key、崩溃恢复和数据库状态机。它们**不证明**真实 Feishu/Resend tenant 权限、真实账号映射、域名发信权限或真人最终收到消息。生产 TaskSync executor 组合与 gated real-tenant probe 仍属于 Task 4F；本报告不宣称这些外部验收已经完成。
