# DELIVER-T20 · contribution 域实体+接口（含贡献度计分引擎）

分支：`task/t20`（自 dev@9b20953 切出）
worktree：`E:\Agent program\CMC_ERP\wt\t20`

## 结论：PASS

## 交付物清单

- 实体（《数据模型》§8）：
  - `apps/api/src/modules/contribution/entities/contribution-ledger-entry.entity.ts`
  - `apps/api/src/modules/contribution/entities/contribution-weight-config.entity.ts`
  - `apps/api/src/modules/contribution/entities/badge.entity.ts`
  - `apps/api/src/modules/contribution/entities/member-badge.entity.ts`
- 危险区计分引擎（《架构》§5）：`apps/api/src/modules/contribution/scoring.ts`（纯函数，同 `task/task-state-machine.ts` 设计原则）
- REST 层：`apps/api/src/modules/contribution/{contribution.service,contribution.controller,contribution.module}.ts` + `contribution-http-error.util.ts` + `contribution-view.util.ts` + `dto/*`
- 测试：`apps/api/src/modules/contribution/contribution-scoring.spec.ts`（13条）+ `contribution.spec.ts`（14条）+ `test-support/fake-contribution-db.ts`
- 迁移：`apps/api/src/migrations/1783110000000-create-contribution.ts`（4表 + 3枚举类型）
- 装配：`apps/api/src/entities.ts`（ALL_ENTITIES 登记四新实体）、`apps/api/src/app.module.ts`（接入 `ContributionModule`）

## 《接口》§3.6 七端点落地情况

| 端点 | 权限 | 状态 |
|---|---|---|
| `GET /contribution/ledger` | `SELF\|DH+` | 已实现，干事查他人 403 FORBIDDEN_VISIBILITY |
| `GET /contribution/leaderboard` | `DH+\|ST` | 已实现，非DH+脱敏（仅排名不含具体分值，按 open_questions"暂定仅排名脱敏"口径） |
| `GET /contribution/weight-config` | `+SA` | 已实现 |
| `PATCH /contribution/weight-config/:dimension` | `+SA` | 已实现，写入新记录不覆盖历史 |
| `GET /badges` | 全体可见 | 已实现 |
| `POST /badges` | `DH+` | 已实现 |
| `POST /members/:id/badges` | `DH+` | 已实现，重复授予 409 RESOURCE_CONFLICT |

## 禁止触碰清单核对（三条红线）

1. **合理拒绝不计入负面统计**：`scoring.ts` `isDeclineEventNegative()` — `isReasonableDecline=true` 时返回 `false`（不计负面）；`null`/`false` 均返回 `true`（计入负面，默认从严）。测试见 `contribution-scoring.spec.ts` "合理拒绝判据"describe 块（4条，含 STOP 点专项：非 declined 记录调用直接抛错）。
2. **接力段落按段独立计入**：`scoring.ts` `buildHandoffSegmentEntries()` — 对每个已结束的 `HoldingTraceRecord` 独立生成一条流水，`sourceHoldingTraceId` 各自指向对应段，不合并给最后一人；进行中（`endAt=null`）的段不参与计分。测试见"接力段落按段独立计入"describe 块（2条）。
3. **权重变更需回归测试快照**：`scoring.ts` `pickEffectiveWeightSnapshot()` — 按 `effectiveFrom<=asOf` 取每维度最新生效权重，历史时刻查询仍取旧值（不覆盖历史）；某维度缺失有效配置显式抛错。测试见"权重变更快照回归"describe 块（3条）。REST 层 `PATCH /contribution/weight-config/:dimension` 写入新记录而非覆盖，测试见 `contribution.spec.ts` "权重调整生效并保留历史快照"用例。

## 关键设计决定（留痕）

1. **`scoring.ts` 采用纯函数而非 `@Injectable` service**：参照 `apps/api/src/modules/task/task-state-machine.ts` 同为《架构》§5 危险区文件的既有先例（纯函数、无 DB 访问、Service 层负责持久化）。曾评估过是否应做成注入式 service（本仓库其余非危险区业务逻辑多为此风格），但危险区表格中唯一另一个"文件级"（非模块级）条目 `task-state-machine.ts` 正是纯函数写法，故采纳该更贴近的先例。
2. **计分公式未发明具体数值权重**：PRD §4.6/§10 开放问题3明确"难度/质量/时效/角色的默认权重，是否先用一套默认值上线再调"尚未拍板，数据模型 §8.2 `ContributionWeightConfig.weightValue` 本身就是运行时可配置项。`computeWeightedScore()` 只实现"原始分×四维权重连乘"这一算法结构（PRD §4.6 字面"难度×质量×时效×角色加权"），权重具体数值完全来自调用方传入的运行时配置，未写死任何数字。
3. **接力段落原始分来源**：数据模型/PRD 均未给出"接力段落"的独立难度/质量原始分公式，`buildHandoffSegmentEntries()` 按该段持有时长（小时）作为基础工作量原始分来源，质量维度评分留给 `qualityRating` 字段由审核人事后补录（不在计分引擎自动计算范围内）。
4. **`Badge.iconAttachment` 类型**：数据模型字面写"ATTACH"，但本仓库既有先例（`timetable-submission.entity.ts` `rawImageAttachment`）落地为 `text[]`（对象存储 key 数组）而非单一 URL 字符串，故遵循既有先例而非重新发明。
5. **leaderboard 脱敏口径**：《接口》§3.6 open_questions 明确"仅显示排名不显示他人具体分值，或按后台配置决定是否对干事开放"尚未最终拍板，本任务按"暂定仅排名脱敏"口径实现（非 DH+ 角色只返回 `rank`+`memberId`，不返回 `totalScore`），与 T22 任务卡描述口径一致，留待用户最终确认更细粒度配置。
6. **`GET /badges` 可见性范围写作 `SELF|DH+|ST`**：接口文档写"全体可见"，本仓库 `VisibilityScope` 语法无独立的"全体已登录"字面量（`PUBLIC` 语义是"跳过鉴权"，与"全体可见但仍需登录"不同），故枚举全部三个角色码表达"任意已登录角色均可访问"。

## GATES_RESULT_JSON（原始输出）

```
[gates] ▶ lint(api): pnpm --filter api lint
[gates] ✅ lint(api) — exit=0

[gates] ▶ tsc --noEmit: pnpm --filter api exec tsc --noEmit
[gates] ✅ tsc --noEmit — exit=0

[gates] ▶ 锚定 (contribution|contribution-scoring)\.spec\.ts$: ...
[gates] ✅ 锚定 (contribution|contribution-scoring)\.spec\.ts$ (≥27) — Tests:       27 passed, 27 total

[gates] ▶ 全量回归(api): ...
[gates] ✅ 全量回归(≥267) — Tests:       294 passed, 294 total

GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\wt\\t20","steps":[{"name":"lint(api)","pass":true,"key":"exit=0"},{"name":"tsc --noEmit","pass":true,"key":"exit=0"},{"name":"锚定 (contribution|contribution-scoring)\\.spec\\.ts$ (≥27)","pass":true,"key":"Tests:       27 passed, 27 total"},{"name":"全量回归(≥267)","pass":true,"key":"Tests:       294 passed, 294 total"}]}
```

锚定 27 条（contribution-scoring.spec.ts 13条 + contribution.spec.ts 14条）≥ 卡片登记 N≥6；全量回归 294 ≥ 267，0 failed 0 skipped。

## MIGVERIFY_RESULT_JSON（原始输出）

```
[migverify] ✅ 起临时PG(mediahub-migverify-12572 @10968) — exit=0
[migverify] ✅ 等待PG就绪 — pg_isready ×2 连续通过
[migverify] ✅ migration:run(空库全量up) — exit=0
[migverify] ✅ typeorm_migrations 落库证据 — 临时库已执行迁移数=10
[migverify] ✅ migration:revert #1/1 — exit=0
[migverify] ✅ migration:run(re-up) — exit=0
[migverify] 清理容器 mediahub-migverify-12572: exit=0

MIGVERIFY_RESULT_JSON:{"pass":true,"reverts":1,"steps":[{"name":"起临时PG(mediahub-migverify-12572 @10968)","pass":true,"key":"exit=0"},{"name":"等待PG就绪","pass":true,"key":"pg_isready ×2 连续通过"},{"name":"migration:run(空库全量up)","pass":true,"key":"exit=0"},{"name":"typeorm_migrations 落库证据","pass":true,"key":"临时库已执行迁移数=10"},{"name":"migration:revert #1/1","pass":true,"key":"exit=0"},{"name":"migration:run(re-up)","pass":true,"key":"exit=0"}]}
```

## 真实 boot + curl 401 证据（§2.6）

一次性 `postgres:15`（端口15432）+ `redis:7`（端口16379）容器，`migrate.js run` 全量迁移（10个）成功后，用 `DATABASE_URL`/`REDIS_URL`/`JWT_SECRET` 真实启动 `main.ts`：

```
[Nest] ... [RoutesResolver] ContributionController {/api/v1}: +0ms
[Nest] ... [RouterExplorer] Mapped {/api/v1/contribution/ledger, GET} route +0ms
[Nest] ... [RouterExplorer] Mapped {/api/v1/contribution/leaderboard, GET} route +0ms
[Nest] ... [RouterExplorer] Mapped {/api/v1/contribution/weight-config, GET} route +0ms
[Nest] ... [RouterExplorer] Mapped {/api/v1/contribution/weight-config/:dimension, PATCH} route +1ms
[Nest] ... [RouterExplorer] Mapped {/api/v1/badges, GET} route +0ms
[Nest] ... [RouterExplorer] Mapped {/api/v1/badges, POST} route +0ms
[Nest] ... [RouterExplorer] Mapped {/api/v1/members/:id/badges, POST} route +0ms
[Nest] ... [NestApplication] Nest application successfully started +9ms
```

无 DI 报错，全应用（含既有全部模块 + 新增 ContributionModule）真实启动成功。

curl 无 token 请求验证 401：

```
$ curl -s -o body.json -w "HTTP_STATUS:%{http_code}\n" http://localhost:13000/api/v1/contribution/ledger
HTTP_STATUS:401
{"error":{"code":"UNAUTHENTICATED","message":"登录状态过期了，重新登录一下"}}

$ curl -s -o body2.json -w "HTTP_STATUS:%{http_code}\n" http://localhost:13000/api/v1/badges
HTTP_STATUS:401
{"error":{"code":"UNAUTHENTICATED","message":"登录状态过期了，重新登录一下"}}
```

验证完毕后已 `kill -9` 服务进程 + `docker rm -f` 两个一次性容器，未污染开发环境。

## 《行为纪律》第3节开发原则五条自查

1. 单一职责——PASS：entities/scoring/service/controller 各自单一职责，scoring.ts 不做DB访问，service 不重复实现计分逻辑。
2. 最简代码——PASS：无向后兼容负担（新模块），无冗余代码；`simplify` 风格审查见下节。
3. 类型严格——PASS：`tsc --noEmit` 0 error，全程无 `any`。
4. KISS——PASS：计分引擎四个导出函数职责清晰，无过度设计（未引入不必要的抽象层）。
5. 文档置信度——PASS：计分公式严格按 PRD §4.6 字面"难度×质量×时效×角色加权"实现连乘结构，未发明具体权重数值；leaderboard 脱敏口径与 Badge 附件类型均遵循既有文档/代码先例而非猜测。

## 偏离留痕

- 无 STOP 触发；未发现文档缺口需要人工确认的阻塞性问题。
- open_questions 相关（leaderboard 脱敏粒度、weight-config 默认权重初值）均按文档已给出的"暂定"口径实现，未触发 STOP，留待后续用户复核（与 T22 卡片描述口径保持一致，非本卡自行拍板新决策）。

## 分支坐标

分支：`task/t20`
