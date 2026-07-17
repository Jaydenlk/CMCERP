# DELIVERY-WAVEG-MOBILE — mobile-portal 视觉全量收口（波G）

分支 `feature/waveG-mobile`，基线 `dev=76f36a8`。任务来源：docs/14 §3 波G节 + docs/15 §3 前端接线规范"样式纪律"。
设计基准：`E:\Agent program\CMC_ERP\新项目前端功能页面\MediaHub 设计交接文档.md`（Warm Editorial 1b 暖纸+朱红）
+ `移动端-接力交接.dc.html` / `移动端-landing招新.dc.html`（旗舰页交互/布局基准，色值逐一比对取自这两份原型）。

## 1. 收口范围与做法

mobile-portal 组件体系原本已是**全 token 驱动**（`packages/ui-mobile/src/tokens.ts` 单一来源，`BigButton`/`Card`/
`TabBar`/`TaskCard`/`ChatWidget/*` 全部消费该文件导出的 `colors`/`spacing`/`radius`/`typography`/`shadow`/`touch`），
这是本次收口能以小改动完成全站视觉替换的关键——收口的主体工作是：

1. **重写 `packages/ui-mobile/src/tokens.ts` 的 `colors`/`shadow`/字体角色**为 Warm Editorial 色值（品牌朱红
   `#D8452B`、暖纸背景 `#F4EEE4`、卡面 `#FFFDF8`、墨色前景 `#201C16`、5 档语义色配套 surface 底色），新增
   `primarySurface`（选中态浅红底）、`warningSurfaceTint`（整页警示氛围极浅底）两个交接文档未直接列出但多处
   页面需要的派生 token，以及 `fontFamilyDisplay`（Noto Serif SC 标题）/`fontFamilyNumeric`（Urbanist）/
   `fontFamilyMono`（Space Mono）三个字体角色 token。
2. **`globals.css` 宿主级背景/正文色同步**为暖纸/墨色，与 tokens.ts 同源（文件头注释显式标注两处必须同步核对）。
3. **逐页扫清绕过 token 直接硬编码 hex 的残留**（`grep "#[0-9A-Fa-f]\{3,6\}"` 全仓 mobile-portal 清零，见 §3），
   统一改用 `colors.*`/`radius.*` token 引用；无对应 token 时新增语义化 token（而非就地发明新 hex）。
4. **页面 H1/卡片主标题统一换成 `fontFamilyDisplay` + `weight.bold`**（对齐 `.dc.html` 的 `font:900 ... 'Noto Serif SC'`
   标题范式），任务号等纯拉丁/数字元信息**不**套 Space Mono（Chinese+数字混排一句话套等宽字体会破坏可读性，
   `.dc.html` 原型也只在纯拉丁串如 `HANDOFF · TASK-2077` 上使用，未在中文夹杂句子里使用——判断依据同源，不跟风套用）。
5. **`BigButton` secondary 变体文字色**从 `primaryDark` 改为 `colors.muted`：比对 `.dc.html`"取消/再想想/婉拒"类
   次要操作按钮统一用中性灰字（`#6B6053`），原实现用品牌色文字与设计源不符，予以对齐。

### 字体加载策略（未采用 next/font/google 的理由）

设计交接文档字体角色为 Caveat/Noto Serif SC/Urbanist/Noto Sans SC/Space Mono，`.dc.html` 通过
`fonts.googleapis.com` 在线加载。本次收口**未引入 `next/font/google`**，改用系统字体栈按衬线/无衬线/等宽角色降级
（`"Noto Serif SC", "Songti SC", "SimSun", serif` 等），理由：`next/font/google` 在 `next build` 时需要网络下载并
自托管字体文件，docs/07 环境纪律倾向 `--prefer-offline`，worktree/CI 构建环境网络可用性不确定，为构建稳定性
（lint+build exit0 是硬性验收门）让步，不引入构建期网络依赖。字体语义角色（衬线标题/几何无衬线正文/等宽元信息）
已通过 token 结构（`fontFamily`/`fontFamilyDisplay`/`fontFamilyNumeric`/`fontFamilyMono`）落地，后续如项目引入
自托管字体资产（woff2 静态文件），只需替换这四个 token 的字体名称，不影响调用方代码。

## 2. 收口页面与组件清单

**`packages/ui-mobile`（token 源 + 共享组件，全 app 生效）**：
- `src/tokens.ts` — 色板/阴影/字体角色重写为 Warm Editorial。
- `src/components/BigButton.tsx` — secondary 变体文字色对齐设计源。
- `src/components/TaskCard.tsx` — 任务状态徽标色改用语义 token（`successSurface`/`infoSurface`/`warningSurface`/
  `dangerSurface`），`pending_review` 从紫色系（`#EDE7F6`/`#6D28D9`，设计交接文档五档语义色未定义"紫色"这一档）
  改为 `warning` 档（待审核=需要人处理但非错误，符合交接文档"警示视觉权重弱于错误"的语义分级）。
- `src/components/ChatWidget/ConfirmCard.tsx` — 高风险确认卡（T33）警示态/成功态改用 `warningSurface`/
  `successSurface` token，内联 SVG 图标描边色改用 `colors.warning`。

**`apps/mobile-portal`（页面级）**：
- `src/app/globals.css` — 宿主背景/正文色 + 字体栈。
- `(main)/tasks/page.tsx` — 我的任务列表：筛选 Tab 圆角、错误 Banner、H1 标题字体。
- `(main)/tasks/[id]/page.tsx` — 任务详情：H1 标题字体、进度阶段卡选中态浅红底（`primarySurface`）。
- `(main)/tasks/[id]/handoff/page.tsx` — 接力交接：TaskSummaryCard H1 标题字体、接手人选项选中态浅红底。
- `(main)/equipment/page.tsx` — 设备台账：成功提示 Banner 圆角/底色。
- `(main)/equipment/_shared.tsx` — 设备模块共享外壳：分级色调映射、错误 Banner、`EquipmentPageShell` H1 标题字体
  （同时修复一处**与本次视觉工作无关的预置 Turbopack 崩溃**，见 §5）。
- `(main)/equipment/BorrowSheet.tsx` — 一键借还底部弹层：时长选项选中态底色。
- `(main)/equipment/[id]/apply/page.tsx` — 高价值设备申请：页面警示氛围底色改用 `warningSurfaceTint` token。
- `(main)/equipment/borrow-records/page.tsx` — 借还记录：状态色调映射全改 token 引用。

**未改动（已是纯 token 驱动，收口后自动继承新色板，无需逐行改）**：`(auth)/login/page.tsx`、根 `page.tsx`、
`(main)/assistant/page.tsx`、`ChatBubble.tsx`、`ChatWindow.tsx`、`Card.tsx`、`TabBar.tsx`、
`FeishuShellProvider.tsx`（无视觉样式）。

**无独立原型、按同一 token+docs/12 延展的页面**：设备借还三态（低价值一键借还/高价值拍照签字/借还记录）、
MediaHub 助手对话页——设计交接文档 §5 旗舰页清单未包含这些页面，均沿用重写后的 `packages/ui-mobile` 组件语言，
未另起视觉体系。

## 3. 验证结果

**lint+build（`node scripts/gates.mjs --frontend mobile-portal`）**：

```
GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\mediahub\\wt\\waveG-mobile","steps":[{"name":"lint(mobile-portal)","pass":true,"key":"exit=0"},{"name":"build(mobile-portal)","pass":true,"key":"exit=0"}]}
```

前置：`pnpm --filter @mediahub/ui-shared build` + `pnpm --filter @mediahub/ui-mobile build`（workspace 依赖产
dist，docs/15 §3 已知坑）。

**硬编码色值清零核实**：`grep -rn "#[0-9A-Fa-f]\{3,6\}" apps/mobile-portal/src --include="*.tsx"` 0 命中（收口前
8 个文件命中）；`packages/ui-mobile/src` 下仅 `tokens.ts` 自身含 hex 字面量（token 定义处本应如此，其余组件文件
0 命中）。

**轻量运行时冒烟**（非 Playwright 视觉验收，仅确认新色板未致运行时崩溃）：`pnpm --filter mobile-portal dev`
起服务后 `curl` 检查 `/login`、`/`、`/tasks`、`/equipment`、`/assistant` 均 200，`/login` 响应体含新品牌色
`#D8452B` 与 `Noto Sans SC` 字体声明，验证后已停止 dev server。

## 4. 接线未碰证明

```
git diff --stat
 .../equipment/BorrowSheet.tsx                      |  2 +-
 .../equipment/[id]/apply/page.tsx                  |  6 +-
 .../equipment/_shared.tsx                          | 20 ++++--
 .../equipment/borrow-records/page.tsx              | 10 +--
 .../equipment/page.tsx                             |  6 +-
 .../tasks/[id]/handoff/page.tsx                    | 14 ++++-
 .../tasks/[id]/page.tsx                            | 14 ++++-
 tasks/page.tsx                                     | 20 ++++--
 apps/mobile-portal/src/app/globals.css             | 12 +++-
 packages/ui-mobile/src/components/BigButton.tsx    |  2 +-
 .../src/components/ChatWidget/ConfirmCard.tsx      | 12 ++--
 packages/ui-mobile/src/components/TaskCard.tsx     | 10 +--
 packages/ui-mobile/src/tokens.ts                   | 73 +++++++++++++-------
 13 files changed, 139 insertions(+), 62 deletions(-)
```

`git diff --stat | grep -i "route\.ts\|real-.*-api-client\|session\.ts"` → **0 命中**。改动的 13 个文件全部是
样式/token/组件外观/JSX 布局属性；未触碰任何 `route.ts`、`real-task-api-client.ts`、`real-equipment-api-client.ts`、
`real-handoff-api-client.ts`、`session.ts`、`mock-*-data.ts`、`feishu-env.ts`。每处改动均为 `style`/`colors.*`/
`radius.*`/`fontFamily*` 属性值替换或纯注释调整，未改动任何 `useEffect`/`fetch`/状态机分支/错误码判断逻辑
（例：`RespondSection`/`ProgressSection`/`InitiateHandoffForm` 等含 409/422 真实边界处理的函数体，本次 diff
零改动，仅其外层 JSX 的颜色/字体属性被替换）。

## 5. 顺手修的预置缺陷（scope 外发现，登记不吞）

`(main)/equipment/_shared.tsx` 第 10 行原注释
`/** 设备分级的色调映射（tone 的唯一来源），供 TierBadge 与高价值申请页头部共用。 */` 触发 **Next.js 16.2.10
Turbopack 的一个确定性 Rust panic**（`crates\next-code-frame\src\highlight.rs:1011`：`end byte index 93 is not
a char boundary`，在该注释字符串的"页"字节中间截断）。经 `git stash` 复验：**该 panic 在 dev 基线（未改任何本次
视觉内容）即可稳定复现，与本次视觉改动无关，是修缮前既存的 build 阻塞缺陷**（`pnpm --filter mobile-portal build`
此前从未在改动这一行的情况下被验证过，故此前未被发现）。因阻塞本卡 build 门禁验收，予以最小化修复（缩短注释、
不改变其技术含义），修复本身不属于视觉收口范围但必须处理才能过 gates；已在此登记披露，未静默顺手改動其他内容。

## 6. Playwright 真机视觉联调待办（未做，按任务要求不伪造）

本次收口仅完成"改代码 + lint/build 通过 + 轻量 HTTP 冒烟"。**真机 Playwright 桌面 375×812/移动视口交互验收未做**
——docs/15 §3 明确"Playwright 全局串行（一次只 1 个 agent 跑）"，需按 leader 排队协议单独申领令牌后走
`verify-frontend-card` 技能完整流程（桌面+移动各走正常流程清单+边界场景，console 0 error，前后截图）。待办事项：
1. 登录页（飞书免登检测态 / 邀请码注册 / 账号登录三态）真机视觉走查。
2. 任务列表→详情→接受/拒绝→报进度→接力交接 全链路真机点击验证（含拒绝理由必填边界、跳阶段二次确认弹窗）。
3. 设备台账低价值一键借还 2 步流程 + 高价值拍照签字 3 步流程真机走查。
4. MediaHub 助手对话页（ChatWindow）移动视口输入区/消息区滚动行为验证。
5. 深色文字/浅色底在真实设备屏幕上的对比度目视复核（本次仅代码层面对齐 token，未做真机可读性抽查）。

## 变更记录

- 2026-07-17：波G mobile-portal 视觉全量收口首次交付。
