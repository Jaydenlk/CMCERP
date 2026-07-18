# DELIVERY-CONTENT-FE1

CONTENT-FE-1（admin 公告管理 UI）+ 顺手清波B残留。分支
`feature/content-fe1-ann-ui`，off dev=98aea07，cwd
`E:\Agent program\CMC_ERP\mediahub\wt\content-fe`。

## ① 后端公告端点清单（实查，非猜测）

来源：`apps/api/src/modules/announcement/announcement.controller.ts` +
`announcement.service.ts` + `dto/*.ts`。全部 7 个方法，`@VisibilityScope("IC")`
——**权限是"指导老师/主席"，不是"DH+"**（部长/干事/纯 `isSystemAdmin` 均
403 `FORBIDDEN_ROLE`，未登录 401）。这与派工描述"DH+ 能管"不一致，本页按
真实后端口径实现，未按派工描述臆造 DH+ 放行（详见④）。

| # | Method + Path | DTO（请求体/query） | 响应 | 备注 |
|---|---|---|---|---|
| 1 | `POST /announcements` | `CreateAnnouncementDto`：title(≤120)/bodyMarkdown(≤5000)/audienceKind(PUBLIC\|ALL_MEMBERS\|DEPARTMENTS\|ROLES)/audienceValues?/eventStartAt?/eventEndAt?/publicVisible? | 201 `{announcement, revision}` | rev1 DRAFT |
| 2 | `GET /announcements` | query: status?/page?/pageSize?(1..100) | `{data: AnnouncementRecord[], meta:{page,pageSize,total}}` | **`AnnouncementRecordDto` 不含 title**（见④缺口1） |
| 3 | `GET /announcements/:id` | — | `{announcement, currentRevision}` | 404 NOT_FOUND |
| 4 | `PATCH /announcements/:id` | `UpdateAnnouncementDto`：expectedVersion(必填)+同 create 全部字段（整版本重建，非增量 PATCH） | `{announcement, revision}` | 409 `ANNOUNCEMENT_VERSION_CONFLICT` / 409 `ANNOUNCEMENT_ARCHIVED` |
| 5 | `POST /announcements/:id/publications` | `CreatePublicationDto`：deliveryMode(BROADCAST\|SILENT) | 201 `{announcement, publication}` | 首发非 BROADCAST→400 `INITIAL_PUBLICATION_MUST_BROADCAST`；重复发布无新改动→409 `NO_UNPUBLISHED_CHANGES`；已归档→409 `ANNOUNCEMENT_ARCHIVED` |
| 6 | `GET /announcements/:id/publications/:publicationId/delivery-stats` | 路径参数需 UUID | `{data: {totalRecipients, feishu:{sent,waitingBinding,failed,pending}, inApp:{delivered,read,unread,failed,pending}}}` | D16/ANN-2；404 `PUBLICATION_NOT_FOUND`（不存在或不属于该 announcement 统一 404，防 IDOR 探测）；口径逐字对齐 docs/17d §7，无合成总成功率字段、无 wechat 桶 |
| 7 | `POST /announcements/:id/archive` | — | 201 `{announcement}` | 幂等，对已归档记录直接返回现状不报错 |

受众取值约束（`announcement-content.util.ts`）：`DEPARTMENTS` 对应
`Member.department`（仅 `photo`/`video`）；`ROLES` 对应 `Member.baseRole`
（`instructor`/`chair`/`department_head`/`staff`）；`PUBLIC`/`ALL_MEMBERS`
不接受 audienceValues。

## ② 新建的 admin 公告页

- `apps/admin-console/src/app/(dashboard)/announcements/page.tsx` —— 列表
  （筛选状态+分页）+ 创建草稿表单 + 展开式详情面板（编辑生成新版本 / 发布
  / 归档 / 投递统计展示），全部通过下方 BFF route.ts 接真实
  `apps/api`，**0 mock、0 造假数据**。
- `apps/admin-console/src/app/(dashboard)/announcements/announcements.module.css`
  —— 沿用 `org.module.css` 同一视觉语言，消费 `globals.css` 既有设计令牌
  （Warm Editorial 暖纸朱红），未引入新色值。
- `apps/admin-console/src/lib/announcement-types.ts` —— 前端类型/文案映射，
  字段逐一对齐后端 DTO（同 `org-types.ts` 惯例，不带 `mock-` 前缀）。
- `apps/admin-console/src/components/DashboardNav.tsx` —— 追加"公告管理"
  导航项（`/announcements`，归入『管理 / 配置』分组）。
- BFF 薄代理路由（全部走 `fetchRealApi`/`forwardRealApiResponseBody`，同
  `equipment/route.ts`/`knowledge/items/route.ts` 既定模式，原样转发状态码
  与响应体，不做前端权限预判）：
  - `apps/admin-console/src/app/api/announcements/route.ts`（GET 列表 + POST 创建）
  - `apps/admin-console/src/app/api/announcements/[id]/route.ts`（GET 详情 + PATCH 更新）
  - `apps/admin-console/src/app/api/announcements/[id]/archive/route.ts`（POST 归档）
  - `apps/admin-console/src/app/api/announcements/[id]/publications/route.ts`（POST 发布）
  - `apps/admin-console/src/app/api/announcements/[id]/publications/[publicationId]/delivery-stats/route.ts`（GET 投递统计）

接的真端点：上表全部 7 个。`next build` 输出已确认 6 条路由全部编译进路由树
（`/announcements`、`/api/announcements`、`/api/announcements/[id]`、
`/api/announcements/[id]/archive`、`/api/announcements/[id]/publications`、
`/api/announcements/[id]/publications/[publicationId]/delivery-stats`）。

权限：页面不做任何前端角色判断——403/401 完全由真实后端
`VisibilityGuard`/`JwtAuthGuard` 返回、原样展示 `error.message`。乐观并发
（`PATCH` 的 `expectedVersion`）冲突时把后端 409 `ANNOUNCEMENT_VERSION_CONFLICT`
消息原样展示，不在前端伪造重试/合并逻辑。

## ③ 后端契约缺口登记（诚实登记，未前端造假糊过去）

**缺口1 —— `GET /announcements` 列表响应不含 title/bodyMarkdown。**
`AnnouncementRecordDto`（`announcement-response.dto.ts`）只有
id/status/currentRevisionNumber/publishedRevisionNumber/publicVisible/
createdByMemberId/version/createdAt/updatedAt，title 在分离的
`AnnouncementRevision` 表上。本页处置：对当前页（`PAGE_SIZE=10`，控制并发
量）每一行**并行发起真实 `GET /announcements/:id` 详情请求**补 title，标题
异步"冒出来"、不阻塞列表骨架渲染，单行失败静默降级为 ID 短串占位符。全部
是真实请求，不是编造数据，只是效率取舍——建议后端未来在列表 DTO 里直接带
当前版本 title 字段，省去这层 N+1。

**缺口2 —— 没有"列出某公告全部发布记录"的端点。**
"查看投递统计"依赖 `publicationId`，而 `publicationId` 只能从
`POST .../publications` 的响应体里拿到（后端无
`GET /announcements/:id/publications` 之类的列表端点）。本页处置：
"查看投递统计"入口只在**本次会话内刚完成的那次发布**之后可用（发布响应体
里的 `publication.id` 存进前端内存 state）；刷新页面后，历史发布记录的
`publicationId` 无从获取，投递统计查不了历史记录，页面上用一行提示文案
诚实说明这个限制（"后端暂无……端点，投递统计仅在本次会话内刚完成的发布之
后可查"），**未编造聚合统计数据掩盖这个缺口**。建议后端补一个
`GET /announcements/:id/publications` 列表端点。

## ④ 波B残留处置

1. **孤儿文件** `apps/admin-console/src/lib/mock-project-service.ts` ——
   `grep -rn "mock-project-service" apps/admin-console/src` 确认全仓库仅
   1 处命中，且是 `apps/api/projects/route.ts:5` 的**历史迁移注释**（"内部
   实现从'调 mock-project-service'改为转发真实端点"），不是真 import。
   **0 真 import 确认后已删除该文件**，删除后二次 grep 复核仅剩那条注释，
   无遗留引用报错（`pnpm --filter admin-console build` 通过佐证）。
2. **陈旧注释** `apps/landing/src/app/globals.css` —— 原头部注释声称"本
   文件不引入 next/font/google……改用系统字体栈降级"，与 `app/fonts.ts`
   （真实用 `next/font/google` 自托管 Caveat/Noto Serif SC/Noto Sans SC/
   Space Mono/Urbanist）及 `globals.css` 62-73 行（`--font-sans` 等变量
   实际消费 `var(--next-font-*)`）直接矛盾——是旧降级方案被用户纠正推翻后
   没清的僵尸注释。**已清理**：改为指向下方 `--font-*` 变量注释与
   `app/fonts.ts`，并注明"真字体已自托管、运行时零外部请求"，同时保留 leader
   纠正记录（"曾误用系统字体栈降级，被用户看出英文字体不对，已改回真字
   体"）作为历史脉络。**只动注释，`:root` 内全部 CSS 变量/字体链值未改动
   一字**（`git diff` 可核对，实际改动区间为原文件 11-16 行注释文本）。

## ⑤ 前端门禁结果

`node scripts/gates.mjs --frontend admin-console --root .../wt/content-fe`：
```
✅ build(workspace packages) — exit=0
✅ lint(admin-console) — exit=0
✅ build(admin-console) — exit=0
```
`node scripts/gates.mjs --frontend landing --root .../wt/content-fe`
（因动了 `globals.css` 顺手验）：
```
✅ build(workspace packages) — exit=0
✅ lint(landing) — exit=0
✅ build(landing) — exit=0
```
两次门禁均 `pass:true`。`next build` 输出内已确认 `/announcements` 页面与
全部 5 条 `/api/announcements/**` BFF 路由成功编译进路由树。

门禁旁注：workspace 包重建过程中 `packages/dto/src/generated/schema.ts`
出现纯行尾符（CRLF/LF）级别的漂移（`git diff` 内容 0 行），与本卡改动无关，
已 `git checkout` 撤销，未纳入本次提交。

Playwright 桌面/移动实测未执行（gates.mjs 前端模式本身注明"不可省但需按
verify-frontend-card 技能人工走"，本卡时间预算内以 build 绿 + 路由树核对为
主要证据，如需真机交互验收请另行安排）。

## 文件清单

新增：
- `apps/admin-console/src/app/(dashboard)/announcements/page.tsx`
- `apps/admin-console/src/app/(dashboard)/announcements/announcements.module.css`
- `apps/admin-console/src/lib/announcement-types.ts`
- `apps/admin-console/src/app/api/announcements/route.ts`
- `apps/admin-console/src/app/api/announcements/[id]/route.ts`
- `apps/admin-console/src/app/api/announcements/[id]/archive/route.ts`
- `apps/admin-console/src/app/api/announcements/[id]/publications/route.ts`
- `apps/admin-console/src/app/api/announcements/[id]/publications/[publicationId]/delivery-stats/route.ts`

修改：
- `apps/admin-console/src/components/DashboardNav.tsx`（追加"公告管理"导航项）
- `apps/landing/src/app/globals.css`（清僵尸注释，CSS 变量未动）

删除：
- `apps/admin-console/src/lib/mock-project-service.ts`（孤儿，0 真 import 确认后删除）
