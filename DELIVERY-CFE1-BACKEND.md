# DELIVERY-CFE1-BACKEND：CONTENT-FE-1 遗留两后端缺口（announcement 公告模块）

- 分支：`feature/cfe1-backend-gaps`（未合并，由 leader 统筹换人复核后合）
- 基线：`dev` @ `f49f5a1`
- worktree：`wt/cfe1-backend`
- 侦察背景：admin-console `apps/admin-console/src/app/(dashboard)/announcements/page.tsx:14-26` 文件头"两处已知契约取舍"

## 改动清单

### ①列表 DTO 缺 title

**问题**：`GET /announcements` 列表响应（`AnnouncementRecordDto`）不含 title/bodyMarkdown——那两个字段活在独立的 `AnnouncementRevision` 表上，前端此前得对列表每一行并行发起 `GET /:id` 详情请求才能拿到标题。

**改动**：
- `apps/api/src/modules/announcement/dto/announcement-response.dto.ts:1,7-42` — `AnnouncementRecordDto` 加 `title?: string`（`@ApiPropertyOptional`）。标 optional 而非必填：该 DTO 类被 `AnnouncementRevisionResponseDto`/`AnnouncementDetailResponseDto`/`AnnouncementPublicationResponseDto`/`AnnouncementOnlyResponseDto` 共用，那几个端点自身已经带独立的 `revision`/`currentRevision` 字段能拿到 title，未在 `announcement` 对象上额外填充本字段——如实反映"不是所有返回该 DTO 形状的端点都会填充"。
- `apps/api/src/modules/announcement/announcement.service.ts:135-172`（`listAnnouncements()`）— 分页查完 `announcementRepo.findAndCount()` 后，追加**一次**批量查询 `revisionRepo.find({ where: { announcementId: In(ids) } })` 取回本页全部 announcement 的全部 revision 行，内存里按 `(announcementId, revisionNumber)` 精确匹配出每条 announcement 的 `currentRevisionNumber` 对应的 title（不是固定拿 rev1，PATCH 后新版本 title 会跟着生效）。
  - 只加 1 次额外查询，不是 N+1；不引入 QueryBuilder join；**不动实体/迁移**（纯查询层，符合红线）。
  - **未补 bodyMarkdown**：核实 admin-console `page.tsx` 只在列表标题上做兜底请求（正文不在列表展示），加 bodyMarkdown 只会让每条列表行多带最长 5000 字符的正文，无消费者，判定不必要。

**未涉及**：delivery-stats 聚合口径完全未动。

### ②缺发布历史列表端点

**问题**：`AnnouncementController` 无 `GET /:id/publications`；`publicationId` 只在 `createPublication()` 响应体里产生，刷新页面后历史发布记录不可恢复，"查看投递统计"入口只在本次会话内刚发布的那次之后可用。

**改动**：
- `apps/api/src/modules/announcement/dto/list-publications-query.dto.ts`（新建）— `ListPublicationsQueryDto`，page/pageSize 分页参数，与既有 `list-announcements-query.dto.ts` 同一约定。
- `apps/api/src/modules/announcement/dto/announcement-response.dto.ts:150-160` — 新增 `AnnouncementPublicationListResponseDto`（复用既有 `AnnouncementPublicationRecordDto`/`AnnouncementListMetaDto`，不建新记录形状）。
- `apps/api/src/modules/announcement/announcement.service.ts:335-360`（新增 `listPublications()`）：
  1. 权限判据**照抄**既有端点的 `assertChairOrInstructor()`（指导老师/主席允许，部长/干事/纯 isSystemAdmin 403 FORBIDDEN_ROLE）——与 `getPublicationDeliveryStats()` 同一模式。
  2. 先 `announcementRepo.findOneBy({ id })` 校验 `:id` 对应的 announcement 是否存在，不存在 → 404 NOT_FOUND（与 `getAnnouncement()`/`archiveAnnouncement()` 同一模式）。
  3. `publicationRepo.findAndCount({ where: { announcementId: id }, order: { sequence: "DESC" }, skip, take })`——**归属校验的核心是这行 `where` 过滤**：绝不允许省略只按分页参数查全表，否则会把别的 announcement 的发布历史一并泄露（IDOR）。已用 mutation 自证（见下）。
- `apps/api/src/modules/announcement/announcement.controller.ts:1-56,126-146`（新增 `listPublications()` 方法，路由 `GET :id/publications`，紧跟在 `POST :id/publications` 之后）— `@VisibilityScope("IC")`，`@Param("id", UuidParamPipe)` 复用既有非 UUID→400 校验管道。

**未涉及**：delivery-stats 端点（`GET :id/publications/:publicationId/delivery-stats`）路由与实现完全未动，回归测试已覆盖"不改既有路由"。

## 单测

新增/修改测试文件：
- `apps/api/src/modules/announcement/announcement.spec.ts:397-441`（新增 `[CFE1-①]` 用例）——断言列表响应含当前版本 title，且 PATCH 产生新 revision 后列表 title 跟着换新（不是固定拿 rev1）。
- `apps/api/src/modules/announcement/announcement-list-publications.spec.ts`（新建，18 个用例）——覆盖：正常返回+排序（sequence DESC）、分页、空列表、权限矩阵（主席/指导老师 200，部长/干事/纯 isSystemAdmin 403）、401 非 404、404（announcement 不存在）、400（非 UUID）、越权/归属校验×2（跨 announcement 不泄露）、不改既有路由回归。

### 运行结果（worktree 内，`NODE_ENV=test LLM_PROVIDER=mock`，前台单跑，未碰 `run-tests.mjs`/PG）

```
npx jest --config jest.config.ts \
  src/modules/announcement/announcement.spec.ts \
  src/modules/announcement/announcement-list-publications.spec.ts \
  src/modules/announcement/announcement-delivery-stats.spec.ts \
  --runInBand

Test Suites: 3 passed, 3 total
Tests:       62 passed, 62 total
```

另跑：`npx tsc --noEmit -p tsconfig.json` EXIT 0；`npx eslint`（改动的 6 个文件）无输出（无报错/警告）。

### Mutation 自证（越权/归属校验守卫）

两处均临时改坏实现 → 对应测试变红 → 复原 → 重跑全绿，过程记录：

1. **①title 用固定 rev1 而非 currentRevisionNumber**：
   ```ts
   title: titleByKey.get(`${a.id}:1`), // MUTATION-TEST
   ```
   → `[CFE1-①]` 用例失败：`Expected: "修改后标题" Received: "初始标题"`（PATCH 后列表标题未跟着换新，证明 join 键确实用了 `currentRevisionNumber` 而非硬编码）。复原后重跑绿。

2. **②`listPublications()` 去掉 `where: { announcementId: id }` 归属过滤**：
   ```ts
   const [data, total] = await this.publicationRepo.findAndCount({
     // MUTATION-TEST: 去掉 where 归属过滤
     order: { sequence: "DESC" }, skip, take,
   });
   ```
   → 2 个越权用例失败：
   - `[越权/归属校验]` 用例：`otherPublication.id` 出现在返回数组里（跨 announcement 泄露）。
   - `[越权]` 用例：`data` 长度从预期 1 变成 3（把全表都返回了）。
   复原后重跑绿（62/62）。

## 交付范围核对

- 只动 `apps/api/src/modules/announcement/` 下 controller/service/dto + 对应 spec，未加迁移，未改 delivery-stats 聚合口径，未碰其他模块。
- `git diff --stat`（不含新建的 2 个文件）：
  ```
  apps/api/src/modules/announcement/announcement.controller.ts       | 22 ++
  apps/api/src/modules/announcement/announcement.service.ts          | 59 ++-
  apps/api/src/modules/announcement/announcement.spec.ts             | 39 ++
  apps/api/src/modules/announcement/dto/announcement-response.dto.ts | 26 +-
  ```
  新建：`apps/api/src/modules/announcement/announcement-list-publications.spec.ts`、`apps/api/src/modules/announcement/dto/list-publications-query.dto.ts`

## 给前端/leader 的后续建议

1. admin-console `announcements/page.tsx:14-21`（已知契约取舍①）可以删掉——列表响应现在直接带 `title`，不再需要对每行并行发详情请求补标题。
2. admin-console `announcements/page.tsx:22-26`（已知契约取舍②）可以删掉——现在有 `GET /:id/publications` 分页端点，"查看投递统计"入口不必再局限于本次会话内刚发布的那一次，可以对历史发布记录也接上统计查询。
3. 本卡未改动 OpenAPI 生成产物（`apps/api/scripts/generate-openapi.js`），若前端走 openapi-typescript 生成客户端类型，需要 leader 统筹跑一次 `pnpm openapi:generate`（或对应脚本）刷新契约文件，本 worktree 未执行（红线未提及、且需要启动完整 app 生成，超出本卡"纯改 controller/service/dto"范围，留给集成阶段）。
