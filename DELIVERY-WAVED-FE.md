# DELIVERY-WAVED-FE — 波D 前端（org + privacy）

工作现场：`E:\Agent program\CMC_ERP\mediahub\wt\waveD-fe`，分支 `feature/waveD-frontend`，基线 `dev@5f36a9a`。
执行者：sonnet（前端专职，不碰后端/token 源）。

## 0. 范围核实（leader 已确认）

波D 原含 org / timetable / privacy 三模块。核实 `apps/api/openapi.json`：`org/timetable/*` 端点数 = 0（`org/timetable/submissions`、`org/timetable/slots` 均不存在于真实 OpenAPI paths），课表提交/确认/查询在真实后端**完全没有落地**。按指令**本卡只做 org + privacy**，timetable 不建、不接空气 UI。

## 1. 真端点摸底（`apps/api/openapi.json` + 源码逐条核对，非猜测）

**org（9 个，非"约10个"——实测精确数字）**：
| 方法 | 路径 | 权限 |
|---|---|---|
| GET | `/org/members` | `ST\|DH+`（全员） |
| GET | `/org/members/:id` | `SELF\|DH+` |
| PATCH | `/org/members/:id` | `SELF\|DH+`（白名单字段按角色收窄） |
| PATCH | `/org/members/:id/status` | `DH+` |
| POST | `/org/members/:id/skills` | `SELF\|DH+` |
| DELETE | `/org/members/:memberId/skills/:skillId` | `SELF\|DH+` |
| POST | `/org/role-assignments` | `DH+` |
| GET | `/org/role-assignments` | `DH+\|SELF` |
| PATCH | `/org/role-assignments/:id/end` | `DH+` |

**privacy（4 个——精确数字，含挂 `Privacy` tag 但路径无 `privacy/` 前缀的 `audit-logs`）**：
| 方法 | 路径 | 权限 |
|---|---|---|
| GET | `/audit-logs` | `DH+\|+SA` |
| GET | `/privacy/retention-config` | `+SA` |
| PATCH | `/privacy/retention-config/:dataCategory` | `+SA` |
| GET | `/privacy/audit-self-check` | `SELF`（全员） |

响应 shape 均直接读源码确认（OpenAPI 未标注 response schema，Nest 未加 `@ApiResponse`）：`org.service.ts`/`member-roster-view.util.ts`/`privacy.service.ts` 逐函数返回类型。关键点：
- `GET /org/members` 按调用者角色返回两种形状之一：DH+ 得 `MemberFullView`（含 studentId/status/baseRole），非 DH+ 得 `MemberRosterListItem`（仅 name/department/skillTags/打码手机号）——前端用 `isMemberFullView()`（判是否含 `studentId`）区分渲染，不额外请求角色来猜。
- `GET /org/role-assignments` 与 `GET /privacy/retention-config` 返回**裸数组**（无 `{data}` 包裹），`PATCH /privacy/retention-config/:dataCategory` 返回**单个对象**（无包裹）——均已核实并按真 shape 透传，不臆造统一包装。
- `PATCH /org/members/:id/status` 迁 `departed` 被业务规则拒绝时 422 `BUSINESS_RULE_REJECTED`，响应体额外带 `outstandingTaskIds`/`outstandingEquipmentIds`（G17 缺口已在其他卡回填为真实查询，非恒空占位）——前端页面原样展示这两个数组。

## 2. 建了什么页（均 admin-console，docs/12 §7.1/§7.3 明确"admin-console 专属入口"，无 mobile-portal 页面）

### org（"成员管理"顶层导航项）
- **`/org/members`**：成员名录，筛选（部门/状态/技能标签）+ 分页，行点击进详情。列内容随响应 shape 自适应（DH+ 多看学号/状态列）。
- **`/org/members/[id]`**：详情页——基础资料（自助编辑 major/phone/email；DH+ 可编辑全部含 baseRole/department）、技能标签（新增/移除，见 §4 缺口①）、状态变更（仅 DH+，下拉只展示状态机合法下一态，迁 departed 时展示离队日期选择，422 时展示未结清任务/设备 id 列表）、角色任命历史只读列表。
- **`/org/role-assignments`**：组织架构总览——DH+ 任命/结束项目组长/器材管理员/系统管理员，筛选角色类型/成员/仅生效中。成员/项目姓名靠客户端拉取已有真实端点 `GET /org/members`、`GET /projects` 做 id→name 展示（非后端聚合、非编造，见文件头注释）。

### privacy（"数据与隐私"顶层导航项，落点 `/privacy`）
- **`/privacy`**（隐私自查，SELF 全员可见，默认落点——同 T22 贡献度"默认给全员能看的内容"原则）：谁查看过我的数据 + 查看理由。
- **`/privacy/audit-logs`**（DH+|+SA）：审计日志查询，筛选动作类型/操作人/涉及成员，分页。
- **`/privacy/retention-config`**（+SA）：三类留存数据（课表/对话记录/业务记录归档）留存天数 + 到期动作配置。
三页共享 `PrivacyTabs` 子导航（同 `ContributionTabs` 先例：403 由目标页自身渲染，不在导航层预判隐藏）。

## 3. 接了哪些真端点

11 个 BFF route 文件，全部薄代理（`fetchRealApi` + 原样透传状态码与 body，同 `equipment/route.ts` 试点模式），覆盖全部 13 个真端点：
`app/api/org/members/route.ts`、`.../[id]/route.ts`（GET+PATCH）、`.../[id]/status/route.ts`、`.../[id]/skills/route.ts`、`.../[id]/skills/[skillId]/route.ts`、`app/api/org/role-assignments/route.ts`（GET+POST）、`.../[id]/end/route.ts`、`app/api/audit-logs/route.ts`、`app/api/privacy/retention-config/route.ts`、`.../[dataCategory]/route.ts`、`app/api/privacy/audit-self-check/route.ts`。

无一处 mock：`grep -r "mock-.*-service" apps/admin-console/src/app/api/org apps/admin-console/src/app/api/privacy apps/admin-console/src/app/api/audit-logs "apps/admin-console/src/app/(dashboard)/org" "apps/admin-console/src/app/(dashboard)/privacy"` **0 命中**。

**契约测试**：本卡全部 route.ts 是纯透传（无 join/无 shape 改写），不同于 `equipment-approvals`/`projects-board` 等需要 `bff-contracts` 测试的聚合型 route——按既定判据（该类测试只为"route.ts 内部做字段拼接、有 join key 漏拼风险"的路由而设）本卡不新增 `bff-contracts` 文件，未回避判据，是判据本身不适用。

## 4. 发现的后端缺口（诚实登记，未擅自编数据糊页面）

1. **技能记录无法按成员批量查询/删除历史记录**：`GET /org/members/:id` 只返回 `skillTags: string[]`（标签值），不含每条技能记录的 `id`/`proficiency`/`equipmentProficiencyTags`。本次会话内新增的技能可删（`POST` 响应带完整实体），但页面刷新后或此前已登记的历史标签只能只读展示，无法定位到具体 `MemberSkill.id` 来调 `DELETE`。**建议**：`GET /org/members/:id` 响应体在 `skillTags` 之外附带完整 `skills: MemberSkill[]`，或另开 `GET /org/members/:id/skills` 端点。
2. **`RoleAssignmentView` 不 join 成员/项目姓名**：`assignedByMemberId`/`memberId`/`scopeProjectId` 均只有裸 UUID。本次前端在 `/org/role-assignments` 页面客户端拉取 `GET /org/members`（全量）+ `GET /projects`（active）做 id→name 映射，功能可用但多打 2 个额外请求；成员/项目数量增长后需要考虑改分页查询或后端补 join。
3. **`getAuditSelfCheck()` 的不变量违反分支抛裸 `Error`**：`privacy.service.ts` 中若发现越权记录缺失 `justification`，直接 `throw new Error(...)`（非 `appHttpError` 信封），落到 NestJS 默认 500 响应，不是 `{error:{code,message}}` 形状。前端 BFF 层原样透传（不加工掩盖），页面按通用错误文案兜底展示。真实场景下该分支不应触发（属纵深防御断言），非本卡应修的症状层问题，登记供后端卡评估是否也走统一信封。
4. **`org/timetable` 端点数=0**：`org/timetable/submissions`、`org/timetable/slots` 在 `apps/api/openapi.json` 中不存在（对照 docs/12 §7.2"后端已实现：课表提交、确认/标记有误、课表时段查询"的描述已过期或指代未来计划）。本卡按 leader 指令不建 timetable 前端，不接空气。

以上 4 条已在本文件登记，供 leader 汇入 `docs/14` §4 台账；未擅自去后端修复（不越权改后端）。

## 5. 视觉 token 决策（重要，避免与 waveG-admin 冲突）

`packages/ui-mobile/src/tokens.ts` 已由波G-mobile 落地 Warm Editorial（朱红 `#D8452B`/暖纸 `#F4EEE4`），但 **admin-console 侧（`apps/admin-console/src/app/globals.css`）尚未被 waveG-admin 收口**——实测 dev 基线 `globals.css` 当前仍是旧 "enterprise navy/blue"（`--color-primary:#0F172A`、`--color-accent:#0369A1` 等），`packages/ui-desktop` 组件（Badge/Table/Button/Pagination/StatCard）也全部消费这套变量名。核实 `wt/waveG-admin` worktree 当前 diff（vs dev）**未触碰任何 token/CSS 文件**——视觉收口线尚未开工。

据此，本卡**只消费既有 CSS 变量名（`var(--color-*)`/`var(--radius-*)`/`var(--space-*)`）与既有 `@mediahub/ui-desktop` 组件**（Table/Badge/Button/Pagination），不硬编码任何色值（含不预先写死 Warm Editorial 的 hex），CSS Module 结构逐字对齐 `contribution.module.css`/`applications.module.css`/`invite-codes.module.css` 既有约定（container/header/title/filters/card/section/messageBanner/forbidden 等类名与间距节奏一致）。**铁律遵守**：未碰 `packages/ui-desktop`/`packages/ui-mobile` 的 `tokens.ts` 或 `globals.css` 源文件——waveG-admin 落地新配色后，本卡页面通过变量继承自动换肤，不需要二次改造，也不会产生并行改色冲突。

## 6. Build/Lint 结果

```
node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --frontend admin-console
GATES_RESULT_JSON:{"pass":true,"root":"...\\wt\\waveD-fe","steps":[
  {"name":"lint(admin-console)","pass":true,"key":"exit=0"},
  {"name":"build(admin-console)","pass":true,"key":"exit=0"}]}
```
- `pnpm --filter "@mediahub/*" build` 先行跑过（否则 ui-desktop 无 dist，页面消费 `@mediahub/ui-desktop` 会 module-not-found）。
- `pnpm --filter admin-console test`：既有 8 套 32 条契约测试全绿（回归无破坏，本卡未新增/未删除任何既有测试）。
- `next build` 路由清单确认全部 17 条新路由正确产出（11 BFF + 6 页面：`/org/members`、`/org/members/[id]`、`/org/role-assignments`、`/privacy`、`/privacy/audit-logs`、`/privacy/retention-config`）。
- 修正 1 处坑：`react-hooks/exhaustive-deps` disable 注释在本仓库 eslint 配置里**未注册该规则**（`packages/config/eslint/base.mjs` 未接 `eslint-plugin-react-hooks`），照抄其它项目常见写法会导致"unused eslint-disable directive"报错——已移除，非本仓库既有先例，供后续卡避坑。
- TypeScript strict：本卡新增文件全程无 `any`（已 grep 确认 0 命中）。

## 7. 联调待办（未伪造，标注留待）

1. **R9 越权真机测**（docs/15 §3 门4）：需要真启 API + 至少 2 个角色（干事 vs DH+/SA）的真实 JWT，curl/Playwright 验证 `/org/members/:id` 干事查他人 403（防枚举，含目标 id 不存在与存在两种情况响应体逐字相同）、`/privacy/*` 三档权限边界、`updateMember` 白名单字段静默丢弃。本次未起真库/真 API 服务（仅 lint+build 门禁范围），未伪造该项验证结果。
2. **Playwright 桌面真机截图走查**：`成员管理→详情→改资料/加技能/变更状态`、`角色任命→创建/结束`、`数据与隐私三页`全流程，按 `verify-frontend-card` 技能要求单独联调（全局 Playwright 串行纪律，避免与其他并行 agent 冲突，未在本卡内抢跑）。
3. **状态变更 422 展示的 id 列表**目前只显示截断 UUID（`outstandingTaskIds`/`outstandingEquipmentIds`），若产品需要展示任务标题/设备名称，需后端在错误体里补 join 或前端另拉详情接口——本卡未做（避免猜测产品是否需要，按真 shape 忠实展示 id）。
4. `/org/role-assignments` 页面的成员/项目下拉固定拉取 `pageSize=100`，若未来成员/项目数超过 100 需要改分页搜索——当前团队规模下未触发，留作观察项。

## 8. timetable 为何未做

`apps/api/openapi.json` 实测 `org/timetable/*` 路径数 = 0，真实后端未实现课表提交/确认/查询任一端点（docs/12 §7.2 的"后端已实现"描述与当前 dev 基线不符）。leader 已核实并在派工中明确"timetable 不在本卡范围，不许编前端接空气"。故本卡不建 `/org/timetable` 相关任何页面或 route，待后端补齐端点 + OCR/GLM 联调后另行立卡。

## 9. 交付文件清单

**BFF routes（11）**：`apps/admin-console/src/app/api/org/**`、`apps/admin-console/src/app/api/privacy/**`、`apps/admin-console/src/app/api/audit-logs/route.ts`
**页面（6 + 2 支撑组件）**：`apps/admin-console/src/app/(dashboard)/org/**`、`apps/admin-console/src/app/(dashboard)/privacy/**`
**共享类型/文案**：`apps/admin-console/src/lib/org-types.ts`、`apps/admin-console/src/lib/privacy-types.ts`
**导航**：`apps/admin-console/src/components/DashboardNav.tsx`（追加"成员管理"/"数据与隐私"两项，追加在数组末尾未打乱既有 11 项顺序）
