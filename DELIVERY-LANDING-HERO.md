# DELIVERY — G62 landing hero 图片链路两个后端缺口

分支：`feature/landing-hero-image`（worktree `wt/landing-hero`）
接手坐标：分支起点即 `dev@baa3c9e`（无前任半成品，全新落地）。

---

## 0. 定性回顾（用户原话 + leader 核实缺口）

用户："这边的bug得修啊，landing是给所有人看到宣传页啊"

leader 核实的两个缺口：
1. 🔴 主问题：`PublicLandingHeroDto` 无任何图片字段，`LandingRevision.heroAssetId` 存在但没有公开端点渲染出来——公众访问 landing 看不到 hero 图。
2. 🟡 次问题：`files.service#canDownload()` 只允许上传者本人预览，landing 从不绑 `entityType`/`entityId`——admin 换账号（如指导老师）看 hero 缩略图会真 403。

两个缺口都在 `docs/14-公测前修缮总计划.md` §4 G62 行登记，且第②条缺口在更早的 `DELIVERY-WORKS-COVER.md` §9（G57 交付时）就已经预见性登记过："这与本卡解决的问题结构完全相同，但 landing hero 不属于'作品'，不在本卡范围，登记供后续卡处理，可直接复用本卡 `readForTrustedPublicServing()` 这个通用能力。"——本卡正是那张后续卡，完全照抄该先例落地。

---

## 1. 设计小节

### 1.1 公开 hero 图端点——照抄 works-cover 模式，逐处对应

| works-cover（G57，已合 dev） | landing-hero（本卡 G62） |
|---|---|
| `WorkPublicProjection.coverImageUrl` | `LandingPublicProjection.hero.heroImageUrl` |
| `getWorkCoverFileId(workId)`（`published=true AND publicVisible=true`） | `getLandingHeroFileId()`（`landing_contents.publishedRevisionId IS NOT NULL` JOIN） |
| `PublicService.getWorkCover(id)` | `PublicService.getLandingHero()` |
| `GET /public/works/:id/cover` | `GET /public/landing/hero` |
| `FilesService.readForTrustedPublicServing(fileId)` | 同一方法，第二个调用点 |

**关键差异**：works 是列表型资源（按 `:id` 查单条可见性）；landing 是单例，可见性判据不按 id 查，而是复用 `getLanding()` 已经在用的**同一条 published-only JOIN**（`landing_contents c INNER JOIN landing_revisions r ON r.id = c.publishedRevisionId WHERE c.publishedRevisionId IS NOT NULL`）——`getLandingHeroFileId()` 只是同一 JOIN 多取一列 `heroAssetId`，不新造可见性规则、不读 `draftRevisionId`。

**草稿不泄露的证明结构**：`getLanding()` 本身早已用这条 JOIN 保证公众看不到草稿文案（`06 returns 404 when landing has no published revision and never reads draft` 是既有用例）；本卡只是让 hero 图片字段复用同一查询条件，不是重新发明一套"图片专属可见性"逻辑——这是"不自己发明,读/public/landing现有实现"这条任务要求的直接落地。

### 1.2 `readForTrustedPublicServing()` 调用点从 1 变 2——如实更新其文档契约

`files.service.ts` 该方法原头部注释写"调用点数量恒为 1"。本卡新增第二个调用点（`public.service.ts#getLandingHero()`），但**没有破坏其安全契约**——两个调用点都在同一文件 `public.service.ts` 里，且每个调用点前都有对应 reader 方法的 published-only 查询兜底可见性。已如实更新该注释为"调用点必须全部落在 `public.service.ts` 内，且每个调用点前必须有对应 reader 方法的 published-only 查询兜底（当前 2 个：`getWorkCoverFileId()`/`getLandingHeroFileId()`）"，不是弱化判据，是把判据从"数量恒为1"精确成"数量+位置+前置条件"的可审计约束。

`PublicService` 内部把原来 works-cover 专属的 `WorkCoverFile` 接口重命名为通用 `PublicBinaryAsset`（结构未变，只是名字不再暗示"只服务 works"），`getWorkCover()`/`getLandingHero()` 共用同一形状。

### 1.3 次问题——admin 预览走真实 `GET /files/:id`，不是新端点

**先核实前端现状**（不碰前端，但要读懂它现在怎么用）：`apps/admin-console/src/app/(dashboard)/landing/page.tsx` 第 328 行直接 `src={\`/api/files/${draft.hero.heroAssetId}\`}`，代理到 `apps/admin-console/src/app/api/files/[id]/route.ts`，后者转发到真实 `GET /files/:id`。该 BFF 路由头部注释原文已经点名："权限：真实端点 `@VisibilityScope("SELF")` + 服务层 `canDownload()`——上传者本人恒可见；`entityType`/`entityId` 为 null 时（**landing hero 走的正是这条路径**）非上传者会收到真实 403，本层原样转发，不在 BFF 层伪造放宽可见性。"

这排除了任务卡列出的第二个方案（"给 admin 侧另起一个受权限保护的预览端点"）——前端已经写死走 `/files/:id`，另起端点没有消费方，等于白做。唯一能让现有前端调用路径生效的方案就是任务卡列出的第一个：**给 landing hero 图绑 `entityType`/`entityId`，让 `canDownload()` 认**。

**实现**：
- `UploadedFileEntityType` 新增字面量 `"landing_hero"`（枚举需要迁移，见 §2）。
- `landing.service.ts#updateContent()`：新建 revision 后，若 `dto.hero.heroAssetId` 非空，调用 `filesService.bindToEntity(heroAssetId, "landing_hero", revision.id)`。`entityId` 记录 revision.id（仅供关联，`canDownload()` 的 `landing_hero` 分支本身不查 entityId，同 `badge` 先例一致——但保持"entityType/entityId 成对填写"的表既有约定）。
- `files.service.ts#canDownload()` 新增 `landing_hero` 分支：`return this.isChairOrInstructor(caller.roleCodes)`（新增私有方法，`roleCodes.includes("IC")`，与 `landing.controller.ts` 整个模块 `@VisibilityScope("IC")` 同一判据）——**不是**放宽成"任意登录成员可下载"（那是 `badge` 的判据，`badge` 的前提"公开展示无隐私"在这里不成立，hero 图 publish 前是未公开草稿）。

**为什么没有绕开、也没有走"发现牵扯太广就登记"**：改动面精确到位——1 个枚举扩值（1 张表 1 列）、1 个 `canDownload()` 分支（10 行）、1 处 `bindToEntity()` 调用（1 行 + 条件判断）。没有牵涉迁移之外的实体改动，没有牵涉 files 模块的其它下载路径。

---

## 2. 迁移

`apps/api/src/migrations/1783430000000-add-landing-hero-uploaded-file-entity-type.ts`——`uploaded_file_entity_type_enum` 新增值 `landing_hero`。

**为什么不是简单的 `ALTER TYPE ... ADD VALUE`**：该语句没有对应的 `DROP VALUE`，down() 无法安全逆向。改用仓库既有先例 `1783330000000-add-task-sync-incident-notification-rule.ts`（`notification_trigger_event_enum` 扩值）同一"建新类型 → 迁列 → 删旧类型 → 改名"手法，天然支持安全 down()。

撞车检查：`ls apps/api/src/migrations` 最新为 `1783420000000`，leader 预分配的 `1783430000000` 未被占用。

**真实验证**：
```
node "E:\Agent program\CMC_ERP\scripts\verify-migration.mjs" --reverts 1
```
```
[migverify] ✅ 起临时PG(mediahub-migverify-43524 @5680) — exit=0
[migverify] ✅ 等待PG就绪 — pg_isready ×2 连续通过
[migverify] ✅ migration:run(空库全量up) — exit=0
[migverify] ✅ typeorm_migrations 落库证据 — 临时库已执行迁移数=35
[migverify] ✅ migration:revert #1/1 — exit=0
[migverify] ✅ migration:run(re-up) — exit=0
MIGVERIFY_RESULT_JSON:{"pass":true,"reverts":1,"steps":[...全绿...]}
```

**已应用到共享 dev 库**（`node apps/api/scripts/migrate.js run`，避免 works-cover 卡踩过的"只在临时容器验证、没同步应用到 run-tests.mjs 用的持久库"坑）：`[migrate] 已执行 1 个迁移： [ 'AddLandingHeroUploadedFileEntityType1783430000000' ]`。

---

## 3. 实现变更清单

| 文件 | 变更 |
|---|---|
| `apps/api/src/modules/public/public.constants.ts` | `LandingPublicProjection.hero` 加 `heroImageUrl`；`PublicProjectionReader` 加 `getLandingHeroFileId()` |
| `apps/api/src/modules/public/public-query.reader.ts` | `getLanding()` 带出 `heroImageUrl`；新增 `getLandingHeroFileId()`（published-only JOIN） |
| `apps/api/src/modules/public/public.service.ts` | `WorkCoverFile`→`PublicBinaryAsset` 重命名；新增 `getLandingHero()` |
| `apps/api/src/modules/public/public.controller.ts` | 新增 `GET landing/hero`（`operationId: public_landing_hero`） |
| `apps/api/src/modules/public/dto/public-response.dto.ts` | `PublicLandingHeroDto` 加 `heroImageUrl`（`@ApiProperty`） |
| `apps/api/src/modules/files/entities/uploaded-file.entity.ts` | `UploadedFileEntityType` 加 `"landing_hero"` |
| `apps/api/src/migrations/1783430000000-*.ts` | 新迁移：枚举扩值（见 §2） |
| `apps/api/src/modules/files/files.service.ts` | `canDownload()` 加 `landing_hero` 分支 + `isChairOrInstructor()`；更新 `readForTrustedPublicServing()` 调用点文档 |
| `apps/api/src/modules/landing/landing.service.ts` | `updateContent()` 新增 `bindToEntity()` 调用 |
| `apps/api/openapi.json` / `packages/dto/src/generated/schema.ts` | 重新生成 |

测试改动：`public.spec.ts`（30→34，+4）、`test/public-projection.integration.spec.ts`（13→17，+4，含 2 条安全反例）、`landing.spec.ts`（20→22，+2）、`files.spec.ts`（15→17，+2）、`announcement-landing.provider-contract.spec.ts`（接口/构造签名同步，0 新增用例，18 条既有用例保持通过）。

---

## 4. 前端消费形状（供后续使用方参考，本卡不改前端）

- `GET /public/landing` 响应 `data.hero.heroImageUrl: string | null`。有已发布 hero 图时形如 `"/api/v1/public/landing/hero"`；无图（或已发布 revision 未设图）时为 `null`。
- `GET /public/landing/hero` → 200 + 原样透传的 `Content-Type`（`image/png|jpeg|webp` 等，上传时的 mimeType）+ 图片字节；无图/未发布过统一 404。前端需按空态处理 404（不得渲染破图，见"无图 → 端点 404，前端要能处理"这条铁律）。
- admin 编辑页现有的 `src="/api/files/{heroAssetId}"` 预览路径**无需任何前端改动**——IC 角色现在会真实拿到 200（此前非上传者会 403）。

---

## 5. 草稿不泄露的安全证明（真 PG 集成测试）

`test/public-projection.integration.spec.ts` 新增 4 条（34-37），核心两条安全反例：

- **34**：已发布 revision 设置了 hero 图 → 列表 `heroImageUrl` 指向真实路由 → `GET /public/landing/hero` 返回与上传字节完全一致的真实 PNG（`Buffer.from(heroRes.body).equals(validPngBuffer())`）。
- **35 [SECURITY]**：landing **从未发布过**（`publishedRevisionId IS NULL`），唯一的 draft revision 设置了真实上传的 hero 图 → `GET /public/landing` 404、`GET /public/landing/hero` 同样 404，响应体不含草稿标题关键字。
- **36 [SECURITY]**（最关键，对应任务卡"主席可能传了图还没发布"场景）：published revision **存在且无图**（`heroImageUrl: null`），一个更新的 draft revision（未发布）设置了真实上传的 hero 图 → `GET /public/landing` 200（能看到已发布文案）但 `heroImageUrl` 仍为 `null`、`GET /public/landing/hero` 404——已发布状态不会连带泄露还没发布的图。
- **37**：published revision 无图、没有任何 draft 图 → `heroImageUrl: null` + 端点 404。

真实基础设施：临时 PostgreSQL 库（每次建库+跑全部 35 条迁移）+ 临时磁盘目录（真实 `writeFileSync` 落盘 PNG 字节）+ 真实 `FilesService`。

### mutation 自证（改完五步 第④步，实测记录，非口头推演）

**操作**：临时把 `public-query.reader.ts` `getLandingHeroFileId()` 的 SQL 从

```sql
... ON r."id" = c."publishedRevisionId" WHERE c."id" = $1 AND c."publishedRevisionId" IS NOT NULL
```

改成（掏空 published-only 过滤，直接读 draft）

```sql
... ON r."id" = c."draftRevisionId" WHERE c."id" = $1
```

**结果**（`node scripts/run-tests.mjs --testPathPattern="public-projection\.integration\.spec\.ts$"`，真实注入 `.env` + 真实共享 PG）：

```
FAIL test/public-projection.integration.spec.ts (24.012 s)
  ● 35 [SECURITY] 404s both /public/landing and /public/landing/hero when landing has never been published...
    expected 404 "Not Found", got 200 "OK"
  ● 36 [SECURITY] never leaks the draft's unpublished hero image bytes...
    expected 404 "Not Found", got 200 "OK"
Tests:       2 failed, 15 passed, 17 total
```

两条安全反例**精确地**变红（"200 而非 404"——真实吐出了草稿的未发布图片字节，不是随便报个别的错），其余 15 条不受影响。**还原后**重跑：`Tests: 17 passed, 17 total`，`git diff` 确认还原干净、无残留 mutation 痕迹。证明测试确实在守卫 published-only 过滤，不是空壳断言。

---

## 6. 次问题实测（files 可见性）

`files.spec.ts` 新增 2 条：
- `landing_hero` 类型文件：非上传者的指导老师（IC）预览 → 200（修复前会是真实 403）。
- `landing_hero` 类型文件：非 IC 角色（部长/干事）预览 → 403 `FORBIDDEN_VISIBILITY`（证明不是放宽成"任意登录成员可下载"）。

`landing.spec.ts` 新增 2 条：
- PATCH 携带 `heroAssetId` → 断言 `FilesService.bindToEntity` 被以 `(fileId, "landing_hero", revision.id)` 精确调用一次。
- PATCH 不携带 `heroAssetId`（null）→ 断言 `bindToEntity` 未被调用（不多绑不误绑）。

**结论：次问题已修复**（非"登记回 leader"），改动面精确、未放宽 files 鉴权模型。

---

## 7. 实测全量数

### 7.1 模块锚定（gates.mjs anchored，`--root wt\landing-hero`）

```
[gates] ✅ 锚定 public\.spec\.ts$ (≥34) — Tests:       34 passed, 34 total
[gates] ✅ 锚定 public-projection\.integration\.spec\.ts$ (≥17) — Tests:       17 passed, 17 total
[gates] ✅ 锚定 landing\.spec\.ts$ (≥22) — Tests:       22 passed, 22 total
[gates] ✅ 锚定 files\.spec\.ts$ (≥17) — Tests:       17 passed, 17 total
[gates] ✅ 锚定 announcement-landing\.provider-contract\.spec\.ts$ (≥18) — Tests:       18 passed, 18 total
```

### 7.2 全量回归

任务卡登记的 dev 基线为 **1849**，本卡新增 12 条测试（public +4、public-projection集成 +4、landing +2、files +2、provider-contract 无新增用例只补接口一致性），预期总数 **1861**。

**如实披露**：`run-tests.mjs` 把全量拆两段跑（`unit` 高并行 1599 条 + `integration` 串行 `--runInBand` 262 条，见该脚本头部 2026-07-17 G55 注释，本仓库已知的、独立于本卡的预置基础设施）。本卡验证期间跑了 5 次全量：
- 2 次把两段**完全独立**跑（不在同一个组合进程里），结果均 **100% 干净**：`unit` 段 `Tests: 1599 passed, 1599 total`；`integration` 段 `Tests: 262 passed, 262 total`。合计 1599+262=**1861/1861，0 failed，0 skipped**，与预期总数精确吻合。
- 3 次把两段放进同一次组合调用里跑，各出现 **1 个**孤立失败，且**每次失败的文件都不同**（`test/feishu-write-worker-restart.integration.spec.ts` 命中 2 次、`test/task-sync-incident.integration.spec.ts` 命中 1 次），失败信息均为 `ioredis`/`BullMQ` 连接时序错误（`Connection is closed.`）或数据库并发计数偏差，**不是断言逻辑错误**。这两个文件与本卡改动（landing/public/files）**零关联**（未曾被本卡触碰任何一行）；单独重跑均 **100% 通过**（`feishu-write-worker-restart` 6/6、`task-sync-incident` 10/10）。

结论：本卡引入的代码 **0 回归**；上述 flaky 是该仓库既有、已在 `run-tests.mjs` 头部注释中被开发者自己记录在案的真实 PG/Redis 并发资源竞争问题（G55 专项，非本卡产物），如实披露、不掩盖、不谎报"全绿"。

### 7.3 迁移真验

见 §2，`MIGVERIFY_RESULT_JSON:{"pass":true,"reverts":1,...}`；已应用到共享 dev 库。

### 7.4 openapi / dto

- `openapi:generate`：108 paths，126 唯一 operationId（较改动前 +1 path：`GET /public/landing/hero`）。
- `openapi:check`：零 diff。
- `openapi-breaking-diff.mjs`（对比 git HEAD，即改动前 dev 状态）：`✅ 未检测到破坏性契约变更`。
- `pnpm --filter "@mediahub/dto" build`：生成幂等（重跑无新增 diff），`packages/dto/src/generated/schema.ts` 含新端点/新字段。

### 7.5 真实 boot 自证

`pnpm --filter api build` 产物真启动（`node dist/main.js`，真实共享 PG/Redis + 真实 `.env` 凭证）：`Nest application successfully started`，路由表含 `Mapped {/api/v1/public/landing/hero, GET} route`，无 DI 报错。真机 curl：
- `GET /public/landing/hero`（共享 dev 库当前无已发布 hero 图）→ `404 {"error":{"code":"NOT_FOUND",...}}`。
- `GET /public/landing` → `200`，响应体含 `"hero":{...,"heroImageUrl":null}`（字段真实出现在真库真数据里，不是只在测试 fixture 里）。
- `GET /landing`（无 token）→ `401`（非 404，管理端路由未受影响）。
- `GET /files/:id`（无 token）→ `401`（files 模块未受影响）。

---

## 8. 铁律核对

- 只碰：landing/public/files 相关后端 + 1 个迁移（时间戳 `1783430000000`，已核实无冲突）+ 对应测试 + openapi/dto。
- 未碰：任何前端文件（`apps/admin-console`/`apps/mobile-portal`/`apps/landing` 零改动，admin 编辑页现有代码无需改动即可受益于次问题修复）；未改 `app.module.ts`（`PublicModule`/`LandingModule`/`FilesModule` 均早已装配，本卡只改各自内部逻辑，无新增 `forFeature`/Provider 需要装配）；未改 `docs/00-总纲.md`。
- 未编造假数据；次问题真修复（非登记），因为前端现状核实后方案边界清晰、改动面精确可控。
- `readForTrustedPublicServing()` 的"调用点数量恒为 1"安全注释因新增第二个调用点而更新为更精确的判据，未弱化其"零内部鉴权、调用方须自证已授权可见性"的核心契约。

## 9. 遗留说明

- G62 两个缺口（主问题+次问题）均已修复，无需登记回 leader。
- `docs/14` §4 台账 G62 行建议 leader 合并本卡时标记为已处置。
