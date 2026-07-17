# DELIVERY — G57 作品封面图能力（landing 作品墙）

分支：`feature/works-cover`（worktree `wt/works-cover`）
接手坐标：分支起点即 `dev@d82e483`（无前任半成品，全新落地）。

---

## 0. 接手第一动作记录（docs/15 §10.2）

```
git branch --show-current      → feature/works-cover
git log --oneline -5           → d82e483 (dev tip, 无独立提交)
git status --short             → clean
git merge-base dev HEAD        → d82e483（等于 HEAD，无偏离）
```

worktree 缺 `node_modules`（未曾 `pnpm install` 过），首个动作已 `pnpm install` 补齐（38s，666 包），非破坏性操作。

---

## 1. 设计小节（先设计后实现，逐条给代码证据）

### 1.1 "作品"在本系统的真实归属 = `Project` 实体

**不是发明，是核实已拍板的既成事实**。证据链：

- `docs/12-前端全功能与页面规格-ClaudeDesign输入.md` §4C.2（旧 PRD 构想）曾设想"作品=知识库 `itemType=portfolio` 条目"，但这只是 PUB-1 立项前的**旧设想**，PUB-1 立项时已经过决策改写。
- `docs/17a-PUB1-完整卡-草案-待拍板.md` D2 决策行（第10行）：

  > D2｜works 数据源与 published 判定｜使用现有 Project，新增 published=false 与 publicVisible=false 两个独立控制字段｜使用 Project.status=closed 作为 published，只新增 publicVisible=false｜**选 A**；Project.status 是生命周期状态机，不能把结项和公开发布绑死。

  §6.3 "Project 真实实体"：`D2-A 增加 published=false 与 publicVisible=false`。
- `docs/14-公测前修缮总计划.md` §0.0 快照第26行确认：**PUB-1 已完成并合入 dev（完整卡=docs\17a，D1-D11 拍板，实现 `aa45bf9`，AUDIT-PUB1 PASS，P-3 已关闭）**——即 D2-A 不是草案，是已拍板并已实现合并的事实。
- 真代码证据：`apps/api/src/modules/project/entities/project.entity.ts` 第78-84行，`Project` 实体确有 `published`/`publicVisible` 两个独立布尔列，注释逐字写着"D2-A"。`apps/api/src/modules/public/public-query.reader.ts` 的 `listWorks()`（改动前）SQL 就是 `FROM "projects" p WHERE p."published" = true AND p."publicVisible" = true`。

结论：`/public/works` 现在返回的、以及 landing 作品墙要消费的"作品"，在本系统的真实实现里就是 `Project`。docs/14 台账里 G57 那行"作品墙到底放什么（创意作品？项目？公告？）"的疑问，在 D2-A 已拍板+已实现的层面已经有唯一答案——**不是"未拍板"，是台账记录滞后于 D2-A 事实**（同 docs/14 第206行"波C缺口核实...台账严重滞后"的先例性质一样）。本卡不改这个既成归属，只在 `Project` 上补封面。

若后续 LAND-FE/波B 想把 landing `/portfolio` 页从"知识库 mock 数据"切到"真实 `/public/works`"，那是另一张卡的事，不在本卡范围（本卡只管封面本身）。

### 1.2 封面怎么存

新增 `Project.coverAssetId: string | null`（列类型 `uuid`，可空，**不建 DB FK**）。

**为什么不是 `text[]` 多图数组**（`BorrowRecord.conditionPhotoAttachment`/`Badge.iconAttachment`/`TimetableSubmission.rawImageAttachment` 那种既有惯例）：那一批字段的历史成因是"飞书表单原始附件字段落地"（`badge.entity.ts` 注释明确"本仓库附件类字段落库约定"），且业务上允许多张。"作品封面"产品语义恒为单张（设计稿"作品封面/片子截帧"，任务卡原文也是单数"给 Project 加封面"）。

**真正对齐的先例是 `LandingRevision.heroAssetId`**（`apps/api/src/modules/landing/entities/landing-revision.entity.ts` 第70-72行）——同样是"单张公开展示图片引用"，同样"`uploaded_files.id` 引用，可空，不建 FK，存在性由服务层 `FilesService.assertFileExists()` 校验"。`coverAssetId` 逐字比照这个更贴切、更晚近的先例，而不是套用不对齐的旧多图数组惯例。

写入校验复用 `FilesService.assertFileExists()`（`apps/api/src/modules/project/project.service.ts` `assertCoverAssetExists()`），错误码转译为本模块专属 `COVER_ASSET_NOT_FOUND`（400），逐字比照 `landing.service.ts` `assertHeroAssetExists()`/`heroAssetNotFound()` 的处理手法。**没有新造上传通道**——`POST /files`/`GET /files/:id` 上传下载端点完全未改，只是新增了一个"谁可以引用哪个已上传 fileId"的业务字段。

### 1.3 `/public/works` 怎么带出封面（公开安全边界）

**新字段**：`WorkPublicItemDto.coverImageUrl: string | null`（`apps/api/src/modules/public/dto/public-response.dto.ts`），无封面时为 `null`。

**新端点**：`GET /public/works/:id/cover`（匿名、限流、`Cache-Control: public, max-age=60, must-revalidate`），返回图片原始字节。

**为什么不能直接复用现成的 `GET /files/:id`**：该端点 `@UseGuards(JwtAuthGuard, VisibilityGuard)`——恒需 JWT。landing 是匿名访客场景，拿不到 token，这正是 G57 卡指出的真缺口（"后端虽有文件上传...但未与作品/项目内容打通"），不是我发明的新需求。

**安全边界怎么保证**（R9"过滤在查询层"教义，与 D2 现有规则完全一致，不新造）：

- `public-query.reader.ts` 新增 `getWorkCoverFileId(workId)`，SQL：
  ```sql
  SELECT p."coverAssetId" FROM "projects" p
  WHERE p."id" = $1 AND p."published" = true AND p."publicVisible" = true LIMIT 1
  ```
  与 `listWorks()` 用的**同一双条件**，不新造可见性规则。找不到行（作品不存在/未公开）或该行无封面，三种情况统一返回 `null`——调用方统一 404，不区分（防侧信道探测哪个条件不满足，同现有 `getAnnouncement()` 对隐藏公告返回 404 而非 403 的既有约定）。
- `FilesService.readForTrustedPublicServing(fileId)`（新增方法）**自身不做任何权限判断**——不是 `canDownload()` 的匿名版本。可见性权威完全在 `getWorkCoverFileId()` 那一步；`FilesService` 只负责按已授权的 fileId 读元数据+字节，头部注释明确标注"误用等同绕过 R9，代码评审须重点核查调用点数量恒为 1"。
- `public.service.ts getWorkCover()` 把两步串起来：非 UUID → 404；`getWorkCoverFileId` 返回 `null` → 404；`readForTrustedPublicServing` 返回 `null`（文件行被删但 project 还引用着这个失效 id 的边界情况）→ 404。全程无路径能让"未公开作品的封面字节"流出。

**真实存储不是走 OSS**——沿用 C-4 既有"本地磁盘 + `UPLOAD_DIR`"约定，没有引入第二套上传/存储系统。

### 1.4 管理端设封面权限

**没有新增端点，没有新增权限**。复用既有 `PATCH /projects/:id`（`@VisibilityScope("DH+")`），给 `UpdateProjectDto`/`CreateProjectDto` 各加一个可选 `coverAssetId` 字段，加入 `UPDATABLE_PROJECT_FIELDS` 白名单。DH+（部长/主席，`isDHPlus()` 判据含 `DH`/`IC`）本来就能改同一行的 `published`/`publicVisible`，现在同一次 PATCH 也能设/清封面（传 `null` 清空，不校验存在性；传字符串必须是已存在的 `uploaded_files.id`）。

---

## 2. 实现变更清单

| 文件 | 变更 |
|---|---|
| `apps/api/src/modules/project/entities/project.entity.ts` | 新增 `coverAssetId: string \| null` 列 |
| `apps/api/src/migrations/1783420000000-add-project-cover-asset.ts` | 新迁移：`projects` 表加一列，无 FK/无索引 |
| `apps/api/src/modules/project/dto/{create,update}-project.dto.ts` | 新增可选 `coverAssetId` 字段（`@IsUUID`） |
| `apps/api/src/modules/project/project-http-error.util.ts` | 新增 `coverAssetNotFound()`（400 `COVER_ASSET_NOT_FOUND`） |
| `apps/api/src/modules/project/project.service.ts` | 注入 `FilesService`；create/update 校验 `coverAssetId` 存在性；白名单加字段 |
| `apps/api/src/modules/project/project.module.ts` | `imports` 加 `FilesModule` |
| `apps/api/src/modules/project/project-view.util.ts` | `toProjectView()` 带出 `coverAssetId` |
| `apps/api/src/modules/files/files.service.ts` | 新增 `readForTrustedPublicServing(fileId)`（零权限判断，供已授权调用方读字节） |
| `apps/api/src/modules/public/public.constants.ts` | `WorkPublicProjection` 加 `coverImageUrl`；`PublicProjectionReader` 加 `getWorkCoverFileId()` |
| `apps/api/src/modules/public/public-query.reader.ts` | `listWorks()` 带出 `coverImageUrl`；新增 `getWorkCoverFileId()` |
| `apps/api/src/modules/public/public.service.ts` | 注入 `FilesService`；新增 `getWorkCover()` |
| `apps/api/src/modules/public/public.controller.ts` | 新增 `GET works/:id/cover`；`PublicResponse` 接口加 `send()` |
| `apps/api/src/modules/public/public.module.ts` | `imports` 加 `FilesModule` |
| `apps/api/src/modules/public/dto/public-response.dto.ts` | `WorkPublicItemDto` 加 `coverImageUrl`（`@ApiProperty`） |
| `apps/api/src/provider-contracts/announcement-landing.provider-contract.spec.ts` | `buildPublicHarness()` 补 `FilesService` 占位 provider + fake reader 补 `getWorkCoverFileId()`（见§8 踩坑记录） |
| `apps/api/openapi.json` / `packages/dto/src/generated/schema.ts` | 重新生成 |

测试改动：`project.spec.ts`（+6 用例）、`public.spec.ts`（+4 用例）、`test/public-projection.integration.spec.ts`（+5 真 PG 用例，含 2 条安全反例）、`test-support/fake-project-db.ts`（补 `FilesService` 完整依赖面）、`announcement-landing.provider-contract.spec.ts`（补依赖，不新增用例，18 条既有用例保持通过）。

---

## 3. 前端拿封面的字段名与形状

- 列表：`GET /public/works` 每条数据新增 `coverImageUrl: string | null`。有封面时形如 `"/api/v1/public/works/{id}/cover"`；无封面时为 `null`（前端按空态渲染，不得拼假图/不得渲染破图）。
- 字节：`GET /public/works/{id}/cover` → 200 + `Content-Type: image/png|jpeg|webp`（原样透传上传时的 mimeType）+ 图片字节；不可见/不存在/无封面统一 404。
- 无需再打第二个请求查询"有没有封面"——`coverImageUrl` 本身就是"是否有封面"的权威信号（`null` = 无）。

---

## 4. 真 PG 集成测试（`test/public-projection.integration.spec.ts`，13/13 通过）

新增 5 条（09-13），核心两条安全反例：

- 09：设置 `coverAssetId` 的已发布可见作品 → 列表返回正确 `coverImageUrl` → 封面路由返回**与上传字节完全一致**的真实 PNG 内容（`Buffer.from(coverRes.body).equals(validPngBuffer())`）。
- 10：无封面作品 → `coverImageUrl: null` + 封面路由 404。
- **11 [SECURITY]**：`published=false` 但 `coverAssetId` 已设置的作品 → 封面路由必须 404（不得把字节吐给匿名访客）。
- **12 [SECURITY]**：`publicVisible=false` 但 `coverAssetId` 已设置的作品 → 同上必须 404。
- 13：不存在的 workId → 404。

真实基础设施：临时 PostgreSQL 库（每次建库+跑全部 34 条迁移）+ 临时磁盘目录（`mkdtempSync`，真实 `writeFileSync` 落盘 PNG 字节）+ 真实 `FilesService`（五个依赖仓储直接绑定同一 `dataSource`）。

---

## 5. mutation 自证（§2 改完五步 第④步，逐句登记）

**目标**：证明 11/12 号安全反例测试不是空壳。

**操作**：临时把 `public-query.reader.ts` `getWorkCoverFileId()` 的 SQL 从

```sql
WHERE p."id" = $1 AND p."published" = true AND p."publicVisible" = true
```

改成

```sql
WHERE p."id" = $1
```

（去掉可见性双条件，注释标注 `MUTATION-TEST-TEMP`）。

**结果**（`DATABASE_URL=... REDIS_URL=... JWT_SECRET=... NODE_ENV=test LLM_PROVIDER=mock npx jest test/public-projection.integration.spec.ts --runInBand`）：

```
● 11 [SECURITY] never serves the cover bytes for a published=false project...
  expected 404 "Not Found", got 200 "OK"
● 12 [SECURITY] never serves the cover bytes for a publicVisible=false project...
  expected 404 "Not Found", got 200 "OK"
Tests: 2 failed, 11 passed, 13 total
```

两条安全反例**精确地**变红（且是"200 而非 404"——真实吐出了隐藏作品的封面字节，不是随便报个别的错），其余11条不受影响（隔离度良好，未产生假红）。**还原后**重跑：`Tests: 13 passed, 13 total`。证明测试确实在守卫查询层的双条件过滤，不是空壳断言。

---

## 6. 实测全量数

### 6.1 模块锚定（gates.mjs anchored）

- `project.spec.ts`：22/22（含本卡新增 6 条：PATCH 设/清/悬空封面各1 + 非DH+403 + POST 建项目带封面/悬空封面各1）
- `public.spec.ts`：30/30（含本卡新增 4 条：cover 200/无封面404/非UUID404/文件行消失404）
- `test/public-projection.integration.spec.ts`（真 PG）：13/13（含本卡新增 5 条，见 §4）

### 6.2 回归/门禁（gates.mjs 最终结果，`--root wt\works-cover`）

```
[gates] ✅ lint(api) — exit=0
[gates] ✅ tsc --noEmit — exit=0
[gates] ✅ 锚定 project\.spec\.ts$ (≥22) — Tests:       22 passed, 22 total
[gates] ✅ 锚定 public\.spec\.ts$ (≥30) — Tests:       30 passed, 30 total
[gates] ✅ 锚定 public-projection\.integration\.spec\.ts$ (≥13) — Tests:       13 passed, 13 total
[gates] ✅ 锚定 announcement-landing\.provider-contract\.spec\.ts$ (≥18) — Tests:       18 passed, 18 total
[gates] ✅ 全量回归 — Tests:       0 failed, 0 skipped, 1849 passed, 1849 total
GATES_RESULT_JSON:{"pass":true,...}
```

全量 **1849/1849**（0 fail 0 skip）= dev 基线 1834 + 本卡新增 15 条（project +6、public +4、public-projection 集成 +5，provider-contract 无新增用例只补依赖）。

**中途踩坑（已处置，详见 §8）**：
1. 新迁移只在 `verify-migration.mjs` 的临时容器里验证过，**未同步应用到 `run-tests.mjs` 全量回归用的持久化共享 DB**（`postgresql://mediahub:mediahub@localhost:5432/mediahub`），首轮全量回归 `privacy-sweep.spec.ts` 报 `column "coverAssetId" of relation "projects" does not exist`；补跑一次 `node scripts/migrate.js run`（对准该共享库）后消失。
2. 扩展 `PublicProjectionReader`/`PublicService` 构造签名后，第三处独立测试实现（`announcement-landing.provider-contract.spec.ts`）漏更新，DI 解析失败炸穿 18 条用例；已修复（§8）。
- 相关模块回归（`files.spec.ts`/`landing.spec.ts`/`equipment.spec.ts`，三者均消费 `FilesService`）：70/70，无回归。
- **真实 boot 自证**（技能 `verify-backend-card` §2.6 要求）：`pnpm --filter api build` 产物真启动（`node dist/main.js`，真 PG/Redis）：`Nest application successfully started`，路由表含 `Mapped {/api/v1/public/works/:id/cover, GET} route`，无 DI 报错。真机 curl：`GET /public/works`→200；`GET /public/works/<随机uuid>/cover`→404；`GET /public/works/not-a-uuid/cover`→404（非路由缺失的假 404，是业务层判定的真 404）。

### 6.3 迁移真验

```
node scripts/verify-migration.mjs --root <worktree> --reverts 1
```
`migration:run(空库全量up)` exit=0（34条迁移全绿）→ `typeorm_migrations 落库证据`=34 → `migration:revert #1/1` exit=0 → `migration:run(re-up)` exit=0。`MIGVERIFY_RESULT_JSON:{"pass":true,...}`。

### 6.4 openapi/dto

- `openapi:generate`：107 paths，125 唯一 operationId
- `openapi:check`：零 diff
- `packages/dto` `pnpm run generate` + `pnpm run build`：通过，`schema.ts` 已更新且生成幂等（重跑无新增 diff）

---

## 7. 铁律核对

- 只碰：作品封面相关实体（`Project.coverAssetId`）/ 迁移 / 上传打通（`FilesService` 新增只读方法）/ `/public/works` 投影 / 管理端设封面（复用既有 `PATCH /projects/:id`）+ 对应测试 + openapi/dto。
- 未碰：任何前端文件（`apps/admin-console`/`apps/mobile-portal`/`apps/landing` 零改动）；未改 `app.module.ts`（`ProjectModule`/`FilesModule`/`PublicModule` 均早已装配，本卡只改各自内部 `imports`）；未改 `docs/00-总纲.md`。
- 作品的领域归属**有明确证据链**（§1.1），未走 STOP——若证据链不成立本应 STOP，现证据充分故未 STOP。

## 8. 踩坑记录（同模式全仓核查，docs/15 §2 第②问）

**扩展 `PublicProjectionReader` 接口后，第一轮全量回归发现第三处独立实现**：`apps/api/src/provider-contracts/announcement-landing.provider-contract.spec.ts` 的 `buildPublicHarness()` 自建了第三份 fake reader + 独立 `Test.createTestingModule`（`public.spec.ts`/`public-projection.integration.spec.ts` 各一份，本文件是本卡新发现的第三份）。给接口新增 `getWorkCoverFileId()` 后：

- `tsc --noEmit` **没有**catch 到该文件缺失接口方法——`apps/api/tsconfig.json` 的 `exclude` 显式排除 `**/*.spec.ts`，静态类型门禁天然覆盖不到测试文件里的接口实现缺口。
- Jest 运行时该文件的 `Test.createTestingModule({...}).compile()` 因为 `PublicService` 新增了必填的 `FilesService` 构造参数、而该文件的 providers 数组没给，DI 解析失败，crash 冒到 `afterAll` 里对 `undefined.app.close()` 二次报错，一次性炸穿本文件 18 条用例。

**处置**：比照同文件里 `buildLandingHarness()` 已有的 `FilesService` 占位手法（`{ provide: FilesService, useValue: { assertFileExists: async () => {...} } }`），给 `buildPublicHarness()` 补一份 `{ readForTrustedPublicServing: async () => null }` 占位 + fake reader 补 `getWorkCoverFileId()` 恒返回 `null`（本契约测试不覆盖封面场景，同 `listWorks()` 恒返回空列表一致的最小占位深度）。**教训固化**：改 `PublicProjectionReader`/`PublicService` 构造签名这类跨文件契约时，`grep -rl "PublicProjectionReader\|PublicService"` 是唯一可靠的"同模式全仓还有几处"排查手段，`tsc --noEmit` 对 `.spec.ts` 文件不覆盖，不能只靠类型门禁兜底。

## 9. 缺口登记（卡外发现，不顺手修）

- **landing hero 图同类缺口**：`LandingRevision.heroAssetId` 目前有字段、有校验，但 PUB-1 D3 决策明确"不输出 heroAssetId，不生成匿名资产 URL；资产另行处理"——`/public/landing` 至今**没有**给 hero 图配套的匿名可读 URL（`public.spec.ts` 用例25 "omits public asset fields" 明确验证了这一点）。这与本卡解决的问题结构完全相同，但 landing hero 不属于"作品"，不在本卡范围，登记供后续卡（LAND-FE 或另立小卡）处理，可直接复用本卡 `readForTrustedPublicServing()` 这个通用能力。
- **docs/14 台账 G57 行滞后**：该行仍写"待用户拍板"，但 D2-A（作品=Project）早已拍板+实现（见§1.1），台账未同步更新，建议 leader 合并本卡时一并订正（同 docs/14 第206行"波C缺口核实台账严重滞后"先例）。
