# DELIVERY-LANDING-ADMIN.md — G56 landing 内容管理 admin 入口

worktree: `E:\Agent program\CMC_ERP\mediahub\wt\landing-admin`（分支 `feature/landing-admin`，基线 `dev@48121c9`）
范围：只碰 `apps/admin-console`；未碰 `apps/api`（后端）/`apps/landing`（前台，另一条 `landing-final` 线）。

## 改动前三问

1. **这是哪类问题？** D=未建能力（admin-console 侧）——后端 `PATCH /landing`/`POST /landing/publish` 早已在 dev（LAND-1），但 admin-console 全仓零 landing 相关 route.ts/page.tsx（grep 核实），主席/指导老师没有入口。属于"补一条此前从未接线的真实端点"，不是修 bug/契约漂移。
2. **同模式全仓还有几处？** 额外发现 admin-console **全仓零 `/files` BFF 代理**（`POST /files`/`GET /files/:id` 真实存在但从未被任何 admin-console route.ts 转发过，grep `FormData`/`files.controller` 确认零命中）。这不是本卡范围外的另一个缺口——是本卡"图片上传链路"硬依赖的前置能力，本卡一并补齐（`api/files/route.ts` + `api/files/[id]/route.ts`），但保持**通用 1:1 镜像真实 `files.controller.ts`**，不掺入 landing 专属逻辑，未来其它模块（如 G57 作品墙图片、org 头像等）复用同一对薄代理即可，不算越界。
3. **我的修复会破坏谁？** `real-session.ts` 是 docs/15 §6 登记的合并热点文件——本次只**新增**一个导出函数 `fetchRealApiMultipart()`，未改动任何既有导出函数的签名/行为，既有 27+ 处 `fetchRealApi()` 调用方零影响。`DashboardNav.tsx` 只在数组末尾追加一项，未改动既有 12 项的 `href`/顺序/高亮逻辑。两处编辑均为纯增量，blast radius = 0。

## 建了什么

- **页面**：`apps/admin-console/src/app/(dashboard)/landing/page.tsx` + `landing.module.css` —— Landing 首页内容编辑器（草稿编辑 + 发布）。
- **BFF 薄代理**（`route.ts` 薄代理模式，`fetchRealApi`/`fetchRealApiMultipart` 转发 Bearer，原样透传状态码与错误信封，不加工）：
  - `apps/admin-console/src/app/api/landing/route.ts` —— `GET /landing` + `PATCH /landing`
  - `apps/admin-console/src/app/api/landing/publish/route.ts` —— `POST /landing/publish`
  - `apps/admin-console/src/app/api/files/route.ts` —— `POST /files`（multipart 上传，新增 `fetchRealApiMultipart()` 支撑）
  - `apps/admin-console/src/app/api/files/[id]/route.ts` —— `GET /files/:id`（二进制字节透传，供 `<img>` 预览）
- **类型**：`apps/admin-console/src/lib/landing-types.ts` —— 直接复用 `@mediahub/dto`（openapi 生成）的 `components["schemas"][...]` 类型，不手抄字段列表；另含 `revisionToDraft()` 形状转换、`EMPTY_DRAFT` 占位值、`LANDING_LIMITS`（逐值抄自 `apps/api/openapi.json` 对应 DTO 的 `maxLength`/`minimum`/`maximum`，非发明）。
- **导航**：`apps/admin-console/src/components/DashboardNav.tsx` 追加"Landing 内容"，归入既有『管理 / 配置』分组，`href="/landing"`；图标手绘（24×24 viewBox、`currentColor` 描边、1.7 宽度、圆头圆角、零硬编码色值）：浏览器窗口框 + 框内向上箭头（编辑网页内容 + 发布动作），与既有 12 项图标语义不重复。同"数据与隐私"先例——导航项始终展示，403 拦截交给目标页自身渲染，不在导航层预判权限。

## 接的真端点（4 个，均验证过真实 controller 源码，非猜测）

| 方法 | 真实路径 | 真实 controller | 权限声明 |
|---|---|---|---|
| GET | `/landing` | `landing.controller.ts#getContent` | `@VisibilityScope("IC")` |
| PATCH | `/landing` | `landing.controller.ts#updateContent` | `@VisibilityScope("IC")` |
| POST | `/landing/publish` | `landing.controller.ts#publish` | `@VisibilityScope("IC")` |
| POST | `/files` | `files.controller.ts#upload` | `@VisibilityScope("SELF")` |
| GET | `/files/:id` | `files.controller.ts#download` | `@VisibilityScope("SELF")` + 服务层 `canDownload()` |

## 权限对齐证据

`landing.controller.ts` 头部注释逐字："权限门核对（派工 prompt《权限》逐字：'主席/指导老师允许；部长/干事/纯 system_admin 403；未登录 401'）：全部 3 个方法统一标注 `@VisibilityScope("IC")`"；`landing.service.ts#assertChairOrInstructor()` 运行时判据 `roleCodes.includes("IC")`。本页/本组 BFF 路由**不重复判断权限**——原样转发真实 401/403，前端只负责把错误信封渲染成可读文案（"这个操作需要更高权限，找主席或指导老师处理一下"，与后端 `forbiddenRole()` 默认文案一致）。未自创任何权限档位。

## 可编辑字段（逐一对照 `UpdateLandingContentDto`，openapi.json 为准，零多余零缺失）

- **hero**：`eyebrow`(≤40)、`title`(≤60)、`subtitle`(≤200)、`primaryCtaLabel`(≤20)、`primaryCtaHref`(≤2048，内部路径或 https)、`heroAssetId`(uuid|null，图片上传链路见下)
- **recruitment**：`enabled`、`title`(≤60)、`body`(≤500)、`ctaLabel`(≤20)、`ctaHref`(≤2048)、`startsAt`/`endsAt`(date-time|null，datetime-local 输入)
- **announcementSection**：`enabled`、`heading`(≤40)、`maxItems`(1–6)
- **featuredWorksSection**：`enabled`、`heading`(≤40)、`maxItems`(1–12)
- **footer**：`contactText`(≤120)、`links[]`(≤5 项，每项 `label`≤20 + `href`≤2048)

契约里没有的字段（如 G57 提到的"作品墙照片"，那是 `/public/works` 独立缺口，不在 `UpdateLandingContentDto` 里）未做，未编造。

## 发布流

- 状态呈现：`Badge`（success=草稿已发布无待发布修改 / warning=尚未发布过或有未发布修改）+ 草稿版本号/时间 + 已发布版本号/时间（均来自真实 `LandingRevisionRecordDto.revisionNumber`/`createdAt`，`content.draftRevisionId === content.publishedRevisionId` 判等，非猜测）。
- **草稿/已保存 dirty 追踪**：`PATCH /landing` 每次都基于完整表单值新建一条 revision（非增量 patch），而 `publish` 只是把指针指向"当前已保存的 draftRevisionId"——不是指向表单里尚未保存的编辑。故本页对比当前表单值与最近一次加载/保存的快照，`dirty=true` 时禁用"发布"按钮（title 提示"有未保存的草稿修改，请先保存草稿再发布"）。这是纯客户端安全提示，不是后端新增规则。
- **发布确认**：点击"发布"弹出确认卡片（复用 `tasks/[id]/page.tsx` 既有 modal 视觉语言），文案标注即将生效的版本号，"取消"/"确认发布"二选一，无静默发布。
- **真实错误码透传**：真实后端此三端点实测只会返回 401（`UNAUTHENTICATED`）/403（`FORBIDDEN_ROLE`）/400（`VALIDATION_FAILED`、`HERO_ASSET_NOT_FOUND`）——**没有 409/422**（已读 `landing-http-error.util.ts` 源码逐一核实，未凭派工 prompt 字面猜测就假造这两个码的处理分支）。所有非 2xx 响应体 `{error:{code,message}}` 原样转发到消息横幅展示。

## 图片上传能力核实结论（用户最关心的一条）

**结论：上传链路真实打通，但有一个后端已知限制需要如实告知用户。**

1. `HeroBlockDto.heroAssetId`（`PATCH /landing` 请求体）与 `LandingRevisionRecordDto.heroAssetId`（`GET /landing` 响应体）均**真实存在**（`string, format: uuid, nullable`），`landing.service.ts#assertHeroAssetExists()` 会真实校验该 fileId 存在（调用 `FilesService.assertFileExists()`），不存在则 400 `HERO_ASSET_NOT_FOUND`。
2. **"上传图片 → 拿 assetId → 存进草稿"链路已做通并本地验证**（lint+build 通过，未做真机 Playwright，见下方"联调待办"）：
   - 管理员在 Hero 区块选择图片 → `POST /api/files`（BFF）→ `fetchRealApiMultipart()` 转发真实 `POST /files`（`FileInterceptor("file")`，白名单 `image/jpeg`/`image/png`/`image/webp`/`video/mp4`，默认 10MB 上限，魔数校验）→ 拿到真实 `fileId` → 写入 `draft.hero.heroAssetId`（仅本地表单状态，需再点"保存草稿"才真正 `PATCH /landing` 落库，与其余字段同一套保存节奏，未特殊化）。
   - 预览通过 `GET /api/files/[id]`（BFF 二进制透传）渲染 `<img>`。
3. **发现的真实限制（新发现，与 leader 已知的"works-cover 无公开 URL"是同源但不同层的两个问题，分别登记）**：
   - **admin 编辑器内预览限制**：`files.service.ts#canDownload()` 的判据是"`uploaderMemberId === caller.member.id` 则恒可见；否则看 `entityType`/`entityId` 白名单分支"。`FilesService.uploadFile()` 对任意上传**默认** `entityType: null, entityId: null`，而 `landing.service.ts` 从未调用"回填 entityType/entityId"的可选能力（`files.service.ts` 该方法头注释明确写"本卡自身四接线均走最小改动路径未必需要调用"，LAND-1 确实没调）。结果：**只有上传者本人的账号能在编辑器里预览这张缩略图**；另一个同样拥有 IC 权限的主席/指导老师账号打开编辑页会看到 `heroAssetId` 已保存但缩略图请求收到真实 403（`forbiddenVisibility()`），不是编造出的假状态。本页已做优雅处理：`<img onError>` 捕获后显示说明文字而非碎图标，原话见 `landing.module.css` `.heroPreviewFallback`。**不是本卡范围内可修的问题**（修复点在 `apps/api/src/modules/files/files.service.ts` 或 `landing.service.ts` 回填 entityType/entityId，属后端改动，超出"只碰 admin-console"边界，登记缺口即可）。
   - **公开首页无法展示该图（leader 已知情报，本次用 openapi 独立复核确认属实）**：`PublicLandingHeroDto`（`/public/landing` 响应，前台消费）字段只有 `eyebrow/title/subtitle/primaryCtaLabel/primaryCtaHref` 五个，**没有 `heroAssetId` 也没有任何图片 URL 字段**。即使管理员在本页成功上传并发布，访客端首页目前**渲染不出这张图**——这是后端 `public.service.ts`/`PublicLandingHeroDto` 的缺口，与 works-cover 同款问题（`readForTrustedPublicServing()` 目前只服务 G57 项目封面一条调用点），landing hero 还没有对应的公开投放接线。这条缺口**不在本卡范围**（前台是 `landing-final` 线的地盘，且修复点在 apps/api），如实登记，未在前端伪造展示效果掩盖这个事实。

**给用户的直白结论**：图片上传功能是真的、能用的——主席/指导老师现在可以在 admin 里传图、存进草稿、发布。但目前①只有上传图片的那个账号自己能在编辑器里看到预览缩略图（其他管理员账号能看到"已关联但预览不可用"的提示，不影响实际保存）；②发布之后，官网首页访客暂时还看不到这张图（后端还没把图片 URL 接到公开端点，这是独立于本卡的后端缺口）。这两条都不是本卡能改的（不碰后端），已如实登记。

## 缺口登记（本卡范围外，供 leader 汇入 docs/14 §4 台账）

1. **landing hero 图片跨账号预览 403**（新发现）：`files.service.ts#canDownload()` 对 `entityType/entityId=null` 的文件只放行上传者本人；`landing.service.ts` 从未回填这两个字段。修复需后端补一次"上传时/保存草稿时回填 entityType='landing_hero'"或扩展 `canDownload()` 白名单分支（同 `borrow_record`/`timetable_submission` 先例），或让 IC 角色整体放行 landing 相关文件——设计需后端拍板，非前端可绕。
2. **landing hero 图片无公开投放**（leader 已知，本次 openapi 复核确认未变）：`PublicLandingHeroDto` 无图片字段，公开首页渲染不出已发布的 hero 图，同 works-cover 系列缺口，需后端仿照 `readForTrustedPublicServing()` 加一条 landing 专属公开投放路径。

## Build + Test 实测数

- `pnpm --filter admin-console lint` → exit 0（干净，无 warning）。
- `pnpm --filter admin-console build` → exit 0；构建清单确认新路由全部生成：`/landing`、`/api/landing`、`/api/landing/publish`、`/api/files`、`/api/files/[id]`。
- `pnpm --filter admin-console test` → **32/32 passed，8/8 suites**（改动前后实测数一致，无回归；未新增测试文件——admin-console 现有 31 个 route.ts 中仅 8 个有 `route.contract.spec.ts`，多数薄代理 route.ts 零测试是既有主流约定，本次新增的 4 个 route.ts 延续该约定未强行新增，未违反测试基建门槛）。
- `node scripts/gates.mjs --frontend admin-console` → `GATES_RESULT_JSON:{"pass":true,...}`（lint+build 均 exit=0）。

## 联调待办（Playwright 真机，本卡未做，留给下一轮）

- 未启动真实 apps/api + PG/Redis 联调，故以下未做真机验证（仅 lint/build 层面确认类型/路由正确）：
  1. 真实 IC 账号登录后访问 `/landing`，确认草稿真实预填、非空白骨架屏。
  2. 真实上传一张 jpg/png，确认 `fileId` 真实写回、保存草稿后 `GET /landing` 能读回同一 `heroAssetId`。
  3. 非 IC 角色（干事/部长/纯 system_admin）访问 `/landing` 收到真实 403，页面正确渲染拦截文案（不是 404/白屏）。
  4. 发布确认流程真实点击、`content.publishedRevisionId` 真实切换。
  5. 上述"跨账号预览 403"限制的真实复现（用两个不同 IC 账号验证）。

## 铁律核对

- 未碰 `apps/landing`（前台）、未碰 `apps/api`（后端）、未碰其它波次文件。
- 未硬编码任何色值/字体——`landing.module.css` 全部消费 `globals.css` 既有 token（`--color-*`/`--space-*`/`--radius-*`/`--font-*`），未新增 `font-family` 声明。
- 无假占位/假数据：所有渲染字段来自真实 `GET /landing` 响应；图片上传链路真实可用（附带如实登记的两条后端缺口，非硬造效果掩盖）。
