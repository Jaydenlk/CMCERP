# DELIVERY — 波G admin-console 视觉全量收口

分支 `feature/waveG-admin`，基线 dev=5f36a9a。范围：`apps/admin-console` + `packages/ui-desktop` 视觉层，零接线改动。

## 1. Token 单一源

`packages/ui-desktop` 没有独立 `tokens.ts`（不同于 `packages/ui-mobile`）——桌面端组件本就走 CSS 自定义属性（`var(--color-x, #fallback)`）读取样式，真正的单一源是 **`apps/admin-console/src/app/globals.css` 的 `:root`**。本次把它从此前"enterprise navy/blue B2B"色板整体重写为 **Warm Editorial**（色值取自《设计交接文档》§2，与 `packages/ui-mobile/src/tokens.ts` 逐一对应）：

- 色板：`--color-primary #D8452B`、`--color-background #F4EEE4`、`--color-card #FFFDF8`、`--color-foreground #201C16`、`--color-border #E5DACB` 等基础色 + **5 档语义色**（`success/info/warning/destructive` 各含 `-bg` 变体 + `neutral`），新增此前完全没有的 `--color-info`/`--color-info-bg`/`--color-success`/`--color-success-bg`（此前这两档语义色在组件里是直接写死的 hex，绕过 token，见下）。
- 圆角：`--radius-sm/md/lg/xl` 由 6/8/10/16 改为 8/10/14/16（贴合原型卡片 14px 圆角），新增 `--radius-pill: 999px`（状态 chip）。
- 阴影：新增 `--shadow-card/-elevated/-button-primary/-fab/-focus-ring`，全部暖墨色/朱红投影，替换组件里散落的 `rgba(15,23,42,...)` 冷色投影。
- 字体见 §2。

`packages/ui-desktop` 全部组件（Button/Badge/StatCard/Table/Board/Pagination/LineChart/BarChart/ChartPrimitives/Nav/Layout/Sidebar/ChatWidget 六件）的 `var(--x, #fallback)` 兜底 hex 同步改为 Warm Editorial 等值，SSR 首帧兜底与 root token 保持同源（改一处两处都要对，头注释已写明）。

## 2. 字体（leader 已纠正，用真字体自托管，不降级系统栈）

`apps/admin-console/src/app/layout.tsx` 用 **`next/font/google`** 在构建期下载并自托管五个角色的真实字体文件（`.next/static/media/*.woff2`，本次构建产出 214 个字体分片文件，运行时零外部请求，不直连 Google CDN）：

| 角色 | 字体 | next/font 变量 | 挂载位置 |
|---|---|---|---|
| 英文字标/logotype | **Caveat**（400/700） | `--font-caveat` → `--font-logotype` | 仅 `Nav.tsx` 品牌区"MediaHub" |
| 中文标题/展示 | **Noto Serif SC**（700/900） | `--font-noto-serif-sc` → `--font-display` | 全站 `h1/h2/h3`（globals.css 全局规则，无需逐页面改） |
| 英文正文/标签/数字 | **Urbanist**（400/500/600/700/800） | `--font-urbanist` → `--font-numeric` | 统计数值/贡献分/任务号旁数字等（`.numeric` 工具类 + 各页 `summaryValue`/`rankScore`/`contribScore` 等类） |
| 中文正文 | **Noto Sans SC**（400/500/700/900） | `--font-noto-sans-sc` → `--font-sans` | `body` 默认字体 |
| 元信息/编号 | **Space Mono**（400/700） | `--font-space-mono` → `--font-mono` | 任务号 `TASK-xxxx`、时间戳、邀请码等（`.mono` 工具类 + 各页 `taskNo`/`assetNo`/`codeValue` 等类） |

`variable` 模式把五个字体挂到 `<html>` 的 CSS 自定义属性上，`globals.css` 再按"角色组合 fallback 链"：中文为主的角色（正文/标题）中文字体在前（其 Latin 伴生字形已够用）；英文为主的角色（数字/编号/字标）西文字体在前、Noto Sans SC 仅作"混入中文字符"兜底——避免中文被西文字体缺字表带偏、也避免数字被中文字体的西文伴生字形带偏。

构建期已验证：本机/本 worktree 网络可达 `fonts.googleapis.com`/`fonts.gstatic.com`，`pnpm --filter admin-console build` 成功拉取并自托管全部字体，产物零外部请求。若未来 CI 环境离线导致该步骤失败，按 leader 要求应 STOP 报告，不得静默降级为系统字体栈——本次未触发该分支。

`packages/ui-mobile` 的既有系统字体降级决定**不在本次改动范围**（那是已合入 dev 的另一波交付物，本卡铁律只碰 admin-console + ui-desktop），如需同样纠正需另开工单。

## 3. 旗舰页照原型收口

### 工作台首页（`(dashboard)/home/page.tsx` + `home.module.css`）

此前是"登录成功占位页"（欢迎语 + 一行提示，无任何业务内容）。本次照 `工作台首页.dc.html` 重做为顶部欢迎区 + 双栏卡片布局（今日待办/我的任务 主列，快捷入口/我的贡献/本周日程/最新动态 侧列），**新增数据全部来自已存在但此前从未被任何页面消费的真实端点**，不新增/不修改 route.ts：

- `GET /dashboard/me`（`fetchRealApi("/dashboard/me")`，真实 `dashboard.service.ts#getMyDashboard()`，SELF 权限）→ 我的任务列表、我的贡献总分、本周日程（原型"今日日程"，因真实数据是按周固定的课表时段而非当日具体事件，如实改标"本周日程"，不夸大数据粒度）。
- `GET /notification/records?pageSize=5`（同一薄代理模式，SELF 权限）→ 最新动态取当前登录人真实收到的通知记录。
- `readRealCurrentUser()`（已有）→ 姓名/角色，`roles.includes("DH")` 做纯展示分支（原型"部长/干事"切换是设计稿演示 toggle，不是真实权限开关，本页按真实 `roles` 走展示分支，不新增/不改任何权限判断）。

**未接的部分按 leader 指示留 TODO，不编造**：
- "部门脉搏"（跨成员的部门级在办/逾期/待派发聚合数字）——admin 侧无对应真实数据源，DH 视角下渲染一张说明卡片，写明"TODO（联调待办）"+ 指向已接线的 `/dashboard` 页面，不伪造数字。
- "让助手建任务"入口——`ChatLauncher` 已是全局真实挂载组件（`(dashboard)/layout.tsx`，T33 交付物），但其对话内容走 `packages/ui-shared` 的 `runMockBotEngine`（源码注释明写"Phase-1 不接真实后端"），不是接了真实 orchestrator 的建任务流程。本页不重复放一个入口制造两套预期，右下角悬浮按钮已是唯一入口；**Bot 是否需要接真实 orchestrator 是后端接线范畴，留给 leader 核实分派**，本卡未改动 `useChatWidget`/`mockBotEngine` 任何一行。

### 任务详情（`(dashboard)/tasks/[id]/page.tsx` + `detail.module.css`）

严格照 `任务详情.dc.html` 重做：状态/优先级/返工 徽标 + 连点走线进度阶段（复用 `PROGRESS_STAGE_ORDER` 真实数据）+ 双审进度（部长/指导老师两行头像+pill，真实 `approvals` 数据按 `reviewRound` 匹配）+ 提交物卡片（`originalVideoUrl`/`cloudDriveLink`，**此前页面 TS 接口已声明这两个字段但从未渲染，本次是首次消费真实数据**）+ 可执行操作 + 驳回理由改真正的居中弹层（此前是卡片内联展开）+ 任务信息侧栏 + 操作记录时间线。

**逻辑零改动，只多读了响应体里本就存在但此前类型未声明的字段**：`actionMessage` 新增 `code`（`body.error?.code`，真实 `{error:{code,message}}` 包络本就带，用于原型"服务端拦下了这步操作"横幅同时展示错误码——这是"设计稿演示真实 409/422 呈现方式"的正面落地，不是新判定）；`approvals`/`task` 类型新增 `createdAt`/`decidedAt`/`deliverableCount`/`deliverableFormat`/`deliverableUsage`（均是真实 `toTaskView()`/`ApprovalRecord` 已经在返回体里携带、`route.ts` 全程原样透传、此前页面 TS 接口未声明因而被丢弃的字段，见 `apps/api/src/modules/task/task-view.util.ts`/`apps/api/src/modules/approval/entities/approval-record.entity.ts` 核对）。`load`/`handleSaveEdit`/`handleDispatch`/`handleReview` 的请求路径/方法/body/判定条件与收口前逐字一致。

**已知后端缺口（如实标注，不新增 route.ts 掩盖）**：
- "派发记录"区块：`route.ts` 头注释已记录真实后端无 `GET /tasks/:id` 级别的 assignment 历史端点，`assignments` 恒为 `[]`，本次保留该区块但按空数组自然不渲染（`assignments.length > 0` 才显示），不删除逻辑也不编造数据。
- "操作记录"目前只能靠 `approvals` 数组重建（信息粒度粗于真实状态机）。真实后端已有 `GET /tasks/:id/state-logs`（`task.controller.ts` 已注册），但 admin-console 无对应 `route.ts` 薄代理——按铁律本卡不新增 route.ts，登记为联调待办，供后续任务卡评估是否需要补一层代理。

## 4. 布局/导航结构性收口（`packages/ui-desktop`）

此前顶栏（`Nav.tsx`）把品牌区 + 11 个导航项 + 用户区揉在一条横条里，与两份旗舰页原型"顶部窄条（品牌+身份）+ 左侧竖排导航"的骨架不符。拆分为：

- `Nav.tsx`：收窄为纯顶栏身份区（品牌标记 + Caveat 字标 + 当前登录人 + 退出）。
- 新增 `Sidebar.tsx`：左侧竖排导航（图标+文字+当前态高亮 `--color-primary-surface` 底），支持 `group` 分组（"通知规则"/"招新管理" 归入"管理 / 配置"分组，照原型）。
- `Layout.tsx`：新增可选 `sidebar` 插槽，组合出"顶栏 + (侧栏 + 内容区)"骨架。
- `apps/admin-console/src/components/DashboardNav.tsx`：改为 `Sidebar` 包装层，11 个真实导航项 + 图标（纯装饰 SVG，照抄原型线性图标；"借还审批"原型无直接对应图标，取"接力交接"双向箭头类比替代）+ 分组，`href`/最长前缀高亮逻辑与收口前完全一致，**R9 权限判断不受影响**。
- 新增 `apps/admin-console/src/components/DashboardTopbar.tsx`：顶栏的 client 包装层（承接"退出登录"副作用，原来在 `DashboardNav.tsx` 里，拆分后各自单一职责）。

`(dashboard)/layout.tsx` 改为同时渲染 `<DashboardTopbar>`（`nav` 插槽）+ `<DashboardNav>`（`sidebar` 插槽），`readRealCurrentUser()`/`realRoleLabelOf()` 调用点不变。

## 5. 硬编码 hex 清零

- `packages/ui-desktop` 六个组件文件里此前**直接写死**（不经过 `var()`）的语义色全部改经 token：`Badge.tsx`/`StatCard.tsx`/`BarChart.tsx` 的 info/success/warning 三色、`ConfirmCard.tsx` 终态卡片的 success 配色。`ChatBubble.tsx` 用户气泡此前误用 `--color-primary`（品牌红）做背景，改回原型实际的深墨 `--color-foground`/新增 `--color-on-ink` token（对照 `工作台首页.dc.html` botMsgsView 用户气泡 `#201C16`/`#FBF7EF`）；`ChatWindow.tsx` 标题栏此前是纯红实心条，改回原型的暖纸底 + 深墨文字。
- `apps/admin-console` 25 个页面的 `*.module.css` 全量扫描：14 个文件里绕过 token 的原始 hex（主要是 `#dcfce7`/`#15803d` 成功色、`#e0f2fe`/`#0369a1` 信息色、`#fef3c7`/`#b45309`/`#92400e`/`#fcd34d` 警示色族，以及 `login.module.css` 两处孤立灰色）全部替换为对应新 token；所有 `var(--color-x, #旧hex)` 形式的兜底值同步更新为 Warm Editorial 等值。
- 全仓库最终扫描（`grep -rn "#[0-9A-Fa-f]{3,6}"` 排除 `var(--...)` 内的兜底值）：仅剩 `globals.css` 的 root token 定义本身与一处滚动条修饰色（`#DDCEB3`，逐一对照原型 `::-webkit-scrollbar-thumb` 同值），无遗留绕过。

## 6. 收口页清单（25 个 page.tsx）

| 页面 | 处理方式 |
|---|---|
| `home` | **旗舰页重做**（§3） |
| `tasks/[id]` | **旗舰页重做**（§3） |
| `tasks` | token 级联 + 状态色 tone 抽到 `mock-task-types.ts#TASK_STATUS_TONE` 共享（原 `tasks/page.tsx` 私有定义，现 home/详情/列表三处复用）+ taskNo 挂 `font-mono` |
| `tasks/batch/[action]` | token 级联（h1/h2 自动继承 serif，卡片自动继承新圆角） |
| `approvals` | token 级联 + 硬编码成功色清零 + taskNo 挂 `font-mono` |
| `dashboard` | token 级联 + 硬编码 muted/card 兜底值修正 + `rankScore` 挂 `font-numeric` |
| `equipment` | token 级联 + `summaryValue` 挂 `font-numeric`、`assetNo` 挂 `font-mono` |
| `equipment/borrow-records` | token 级联 + 硬编码成功色/destructive 兜底值清零 |
| `projects` | token 级联 + 硬编码成功色清零 |
| `contribution` | token 级联 + 硬编码成功色清零 |
| `contribution/badges` | token 级联 |
| `contribution/leaderboard` | token 级联 |
| `contribution/weight-config` | token 级联 |
| （贡献度曲线组件 `curve.module.css`） | `summaryValue` 挂 `font-numeric` |
| `knowledge` | token 级联 + 硬编码成功色清零 |
| `knowledge/[id]` | token 级联 |
| `knowledge/review-queue` | token 级联 |
| `notification-rules` | token 级联 + 硬编码成功/信息/警示三族色清零 |
| `schedule` | token 级联 + 硬编码警示/信息色清零 |
| `recruitment/applications` | token 级联 + 硬编码成功色清零 |
| `recruitment/applications/batch` | token 级联 |
| `recruitment/invite-codes` | token 级联 + 硬编码成功色清零 + `codeValue` 挂 `font-mono` |
| `login` | token 级联 + 两处孤立灰色清零 |
| `login/callback` | token 级联 |
| `login/feishu-mock` | token 级联 + 硬编码信息色清零 |
| `/`（根重定向页） | 无视觉内容，不涉及 |

**共同基础项**（对全部 25 页生效，不逐页重复列）：Warm Editorial 色板经 `globals.css :root` 级联；`h1/h2/h3` 全局挂 `--font-display`（Noto Serif SC）；卡片圆角随 `--radius-lg` 6→10→**14px** 统一变圆；`Nav`/`Sidebar`/`Layout`/`Button`/`Badge`/`Table`/`Board`/`Pagination`/`StatCard`/`LineChart`/`BarChart`/`ChatWidget` 全部组件外观随 token 联动更新，无需逐页改代码。

## 7. 验证结果

- `node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --frontend admin-console` → `GATES_RESULT_JSON:{"pass":true,...}`（lint exit=0，build exit=0）。
- `pnpm --filter admin-console test` → 8 test suites / 32 tests 全绿（契约测试，未受影响）。
- `pnpm --filter "@mediahub/*" build` → 全部 7 个包（含 `ui-desktop`）构建通过。

## 8. 接线未损证明

```
git diff --stat 仅涉及：
  apps/admin-console/src/**（page.tsx / *.module.css / globals.css / layout.tsx / components/*）
  packages/ui-desktop/src/**（components/* / index.ts）
git status --short | grep -i "route\.ts"           → 空
git status --short | grep -i "api-client\|session" → 空
git status --short | grep -vE "apps/admin-console/|packages/ui-desktop/" → 空
```

零改动：`route.ts`（全部）、`lib/real-session.ts`、`lib/real-*-api-client.ts`、`apps/api`、`apps/landing`、`apps/mobile-portal`、`packages/ui-mobile`、`packages/ui-shared`（`useChatWidget`/`mockBotEngine` 逻辑不动）。`home/page.tsx`/`tasks/[id]/page.tsx` 新增的数据读取全部调用**已存在**的 `fetchRealApi()`/既有 `/api/tasks/[id]` 路由，未新建/未修改任何 `route.ts`。

## 9. 联调待办（不伪造，留给下一步）

1. **Playwright 真机视觉验收**——本卡未跑，需桌面视口人工/自动化走查 25 页 + 两旗舰页交互（任务卡要求的"最后单独联调"环节）。
2. **工作台首页"部门脉搏"**——DH 视角下部门级聚合数字暂无真实数据源，页面内已留 TODO 说明卡片，需 leader 核实是否有等价端点或需新开任务卡。
3. **ChatWidget 是否接真实 orchestrator**——`useChatWidget` 当前走 `runMockBotEngine`，本卡未改动；若需要接 `apps/api/src/modules/bot/orchestrator` 真实对话，需另立后端接线任务卡（非视觉层范畴）。
4. **任务详情"操作记录"精度**——真实 `GET /tasks/:id/state-logs` 已存在但 admin-console 无 `route.ts` 代理，当前用 `approvals` 重建时间线，颗粒度粗于真实状态机；建议后续任务卡评估是否需要补一层薄代理。
5. **任务详情"派发记录"**——`route.ts` 已注明真实后端无按任务查 assignment 历史的端点，该区块永远不渲染（`assignments` 恒 `[]`），非本卡引入，如实保留现状。
6. **`next/font/google` 构建期网络依赖**——本次在本 worktree 环境验证可用（`fonts.googleapis.com`/`fonts.gstatic.com` 可达，构建产出 214 个自托管字体分片），若正式 CI 环境网络策略不同导致构建期拉取失败，需按 leader 指示 STOP 报告，评估切 `next/font/local`（字体文件入库）而非静默退回系统字体栈。

## 10. 采用 token 源一览

单一源：`apps/admin-console/src/app/globals.css` 的 `:root`。消费方：`apps/admin-console` 全部 `*.module.css` + `packages/ui-desktop` 全部组件（经内联 `style` 的 `var(--x, #fallback)`）。字体角色对照见 §2；色板/圆角/阴影 token 全名见 §1，源码内注释均标注与《设计交接文档》§1/§2 的对应关系。
