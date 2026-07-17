# DELIVERY-WAVEG-LANDING — landing 视觉收口（波G）

分支 `feature/waveG-landing`，基线 `dev=d82e483`。设计基准（权威，逐条照做）：
`E:\Agent program\CMC_ERP\新项目前端功能页面\landing 招新.dc.html`（旗舰原型，本卡主基准）+
`移动端-landing招新.dc.html`（移动端视口基准）+ `MediaHub 设计交接文档.md`（token/字体/状态色规范）+
`MediaHub 设计方向.dc.html`（视觉基座 1b Warm Editorial）。

现状是收口不是重写：`apps/landing/src/app/page.tsx`/`join/`/`portfolio/`/`api/` 与
`src/components/*` 既有骨架保留，本卡重写的是视觉层（token/组件样式/区块内部结构/文案语气），
不改路由结构、不改数据契约（`api/knowledge/items` mock 路由与其消费者 `use-portfolio-items.ts`
零改动，见 §5）。

## 0. 字体纠正记录（leader 纠正，权威覆盖早前参照）

本卡最初参照 `packages/ui-mobile`（波G-mobile）"未引入 `next/font/google`，系统字体栈降级"的
既有决定，被用户一眼看出英文字体不对而**推翻**。landing 是对外招新页，字体保真度是第一印象的
一部分，`MediaHub 设计交接文档.md` §字体系统指定的字体是**权威**，不接受系统字体替代。

**改用 `next/font/google` 自托管**（`apps/landing/src/app/fonts.ts`）：构建期从 Google Fonts
下载字体文件并打包进 `.next/static/media/*.woff2`，**运行时零外部请求**——本次构建产物验证：
生产构建 `.next/static/media` 下 214 个 `.woff2` 分片（CJK 字体按 unicode-range 分片，浏览器
按页面实际用到的字符范围取用，非一次性拉取全量），Playwright 网络面板核实首页加载的字体请求
全部来自 `http://localhost:PORT/_next/static/media/*.woff2`，**零次**请求
`fonts.googleapis.com`/`fonts.gstatic.com`。构建环境本次验证可正常联网拉取字体源文件，未触发
"离线降级 next/font/local"或"STOP 报 leader"分支。

**角色 → 字体映射**（逐条取自设计交接文档 §1，未自创映射）：

| 角色 | 字体 | next/font 变量 | 权重 | 使用位置 |
|---|---|---|---|---|
| 英文字标/logotype | **Caveat** | `--next-font-caveat` | 400/700 | 仅 `SiteNav`/`Hero`/`SiteFooter` 的 "MediaHub" 品牌字，**不用于正文/数字** |
| 中文标题/展示 | **Noto Serif SC** | `--next-font-noto-serif-sc` | 700/900 | 全站 `h1`/`h2`/`h3`（`--font-display` token） |
| 英文正文/标签/数字 | **Urbanist** | `--next-font-urbanist` | 400/500/600/700/800 | `--font-sans`/`--font-numeric` token（时间线 "01–04"、日期、正文里的西文/数字字符） |
| 中文正文 | **Noto Sans SC** | `--next-font-noto-sans-sc` | 400/500/700/900 | `--font-sans` token 的 CJK 兜底 |
| 元信息/编号 | **Space Mono** | `--next-font-space-mono` | 400/700 | 全站 eyebrow 标签（如 "JOIN US · 26 届招新"）、"YOUR FIRST YEAR" |

**中英混排 fallback 顺序**（`globals.css`）：`--font-sans: var(--next-font-urbanist), var(--next-font-noto-sans-sc), "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif;`
——Urbanist 排在 Noto Sans SC **之前**。CSS `font-family` 按字符逐个匹配而非整串二选一：同一段落里
西文字母/数字命中 Urbanist，Urbanist 未覆盖的 CJK 字符自动回退到 Noto Sans SC，两种文字各自用
设计指定字体渲染，不需要手动拆 `<span>`。`--font-display`（中文标题角色）headings 在设计稿里是
纯中文短语，未叠加 Urbanist，直接 `Noto Serif SC` + 系统衬线兜底。

Playwright 实测截图核对（对照 `landing 招新.dc.html` 原型字体呈现）：MediaHub 字标为手写钢笔体
（非系统无衬线冒充）；大标题为粗衬线（笔画有明显衬线细节，非 SimSun/Songti 系统字重）；
"01"–"04" 数字为 Urbanist 几何圆体特征字形；eyebrow "YOUR FIRST YEAR" 为等宽 Space Mono。

## 1. Token 单一源

`apps/landing/src/app/globals.css` 就地建立 landing 自己的 CSS 变量单一源（`:root` 下
`--color-*`/`--font-*`/`--space-*`/`--radius-*`），**不消费 `packages/ui-mobile`**（该包
明确限定仅供 `apps/mobile-portal` 使用，红线 R7 两端不得共用组件/断点），**未改动
`packages/ui-desktop`**（waveG-admin 线在改的另一套 token 源，本卡零触碰，`git diff` 可证）。
色值与 `packages/ui-mobile/src/tokens.ts` 的 Warm Editorial 数值逐一比对一致（同一视觉语言的
两处独立声明），确保跨端视觉语言统一但物理隔离、互不依赖。

## 2. 逐区块设计稿对照

| 设计稿区块 | 落地位置 | 对照情况 |
|---|---|---|
| `nav`（透明浮层→滚动后纸色磨砂底） | `SiteNav.tsx` | 用 `IntersectionObserver` 监听 Hero 内 `#hero-top-sentinel` 哨兵元素复刻滚动态切换；非首页路由（`/join`/`/portfolio`）恒为已滚动态（无透明 Hero 可衬） |
| `#home` Hero | `Hero.tsx` | 版式/文案/双 CTA/滚动提示箭头逐一对齐；主视觉大图见 §3 诚实占位披露 |
| `#depts` 部门介绍 | `DepartmentsSection.tsx` | padding `100px 6vw 56px`、两卡渐变遮罩压字、tag chip 均对齐；真实部门代表作图见 §3 |
| 过渡语"认识我们最快的方式…" | `page.tsx` 内联 | 文案/箭头图标对齐 |
| `#works` 作品墙·近期精选 | `page.tsx` + `WorksWall.tsx` | padding `36px 6vw 40px`、4 列马赛克网格（大图2x2+视频2x1+单格×2+宽幅2x1+视频1x1+单格）逐格对齐；图数据源见 §3（🔴 特殊处置） |
| `#events` 往期活动 | `page.tsx` + `EventsSection.tsx` | padding `24px 6vw 104px`、卡片"图+标题+一句话概述"（不展示日期/地点徽标）对齐 |
| 深色宣言区（无 id） | `ManifestoSection.tsx`（新增） | padding `118px 6vw`、文案逐句取自设计稿、3 关键词 在场/留下/成为 对齐 |
| `#why` Your First Year | `JoinReasons.tsx`（重构） | background `#EFE7D8`、padding `100px 6vw`、虚线连接编号时间线（01–04，最后一步实心强调）对齐 |
| `#join` 招新 CTA | `page.tsx` + `RecruitmentCta.tsx`（`variant="onRed"`） | background 品牌红、padding `104px 6vw`、双按钮并排（实心白底 vs 半透明白描边）+ 收尾提示行对齐 |
| footer | `SiteFooter.tsx` | 深色底、字标+机构全称、三个导航链接、Space Mono 版权行对齐 |

**移动端**：响应式断点核对 `移动端-landing招新.dc.html`——顶栏仅留 Logo+"加入"按钮（导航链接
在 `≤640px` 收起，同移动原型顶栏结构）；`#works` 网格在 `≤900px` 降为 2 列、`≤560px` 缩小行高；
部门卡在 `≤640px` 由并排改纵向堆叠。Playwright 390×844 视口截图核对与移动原型版式一致。

## 3. 🔴 作品墙特殊处置（图数据源 + 空态）

**处置①（结构/图位）**：`WorksWall.tsx` 按设计稿网格逐格还原（`GRID_SLOTS` 定义 7 格的
跨列/跨行/媒介类型元数据），用真实图片组件渲染——有 `coverImageUrl` 时渲染带懒加载
（`loading="lazy"`）的真实 `<img>`；视频格叠加 `▶ 视频` 徽标 + 播放按钮
（`VideoPlayTrigger.tsx`）。

**处置②（数据源 TODO，不编假图）**：当前**不**从 `/portfolio` 使用的 `api/knowledge/items`
mock BFF 取数（该 mock 用 Unsplash 图库图 + 一条刻意失效链接模拟内容，是 T40 既有决定、
`git diff` 证实本卡零改动，见 §5）。首页 `#works` 是全站转化路径上最强的说服物料、紧跟
Hero，用 stock 图冒充"我们拍过的浙理"是反屎山铁律要打的假数据。`lib/works-preview-types.ts`
定义 `WorkPreviewItem`（`coverImageUrl` 可选，恒为 `undefined`），`page.tsx` 内联
`TODO(works-cover 后端)` 注释标注：待 `/public/works` 补上封面 URL 字段后，调用方改为真实
fetch 传入 `<WorksWall items={...} />`，网格结构本身无需改动。

**处置③（诚实空态）**：`coverImageUrl` 缺失时，每格渲染相机图标占位（**非**
`PortfolioImage.tsx` 用的"断裂图标"——刻意区分"结构位就绪、作品待上线"与"图片真实加载失败"
两种语义，避免诚实占位被误读成故障）；网格下方追加一行诚实提示"作品封面陆续上线中，完整
作品墙持续更新。"，语气对齐设计稿"招新"文案的活泼调性，不假装有内容。

**`/portfolio` 独立页**：设计稿只在 `#works` 里给出一个链接（"查看全部作品 /portfolio"），
未给独立原型，本卡按同一 token/组件语言延展视觉（header/grid/CTA 收口）。该页 mock 数据取数
逻辑（`usePortfolioItems`/`api/knowledge/items`）**不属于本卡范围**（B-LANDING 另有归属，
mock 去留不归本卡决定），本卡零改动该链路，仅重做 `PortfolioWall.module.css`/
`PortfolioImage.module.css` 视觉。

## 4. 已披露的偏离设计稿之处

1. **主视觉/部门代表作/往期活动配图**：设计稿要真实照片（"主视觉大图""部门代表作""校运会
   现场"等），当前无可用真实团队摄影素材。本卡**不盗用/编造网络图片冒充 MediaHub 真实拍摄**，
   Hero 用与品牌 token 同源的暖色场景光渐变+镜头光环装饰；部门卡/往期活动卡用图标+渐变占位。
   视觉基调忠于设计稿暗角+暖光气质，待真实图片资产交付后只需替换背景层为 `<img>`，不影响
   文案/排版结构。
2. **"近期活动预告"（`UPCOMING_EVENTS`）**：设计稿没有对应内容，是既有交付延续（T40）。
   未沿用原实现"单独放在末尾 CTA 之后"的位置——那样会分散设计稿"`#join` 是全页最后一个内容
   区块、结尾即决策点"的收尾节奏（frontend-logic-design 判据：CTA 之后不应再出现内容稀释
   紧迫感）。改为并入 `#events` 区块内、往期活动下方，视觉权重弱于 past 卡片。
3. **成员风采（`MemberHighlights`）**：设计稿无对应区块，是既有交付内容（T40）延续，非本卡
   新增发明。删除已交付内容属于产品/信息架构决定，超出本卡"视觉收口"范围，故保留并按同一
   token 收口视觉，位置从原"末尾预告区之后"移到 `#why` 与 `#join` 之间。
4. **`RecruitmentCta` 双变体**：`variant="onPaper"`（默认，`/join` 页）保留 T40 既有的
   "主按钮+次文字链接"不对等视觉（ui-ux-pro-max"每屏一个主 CTA"判据，同 T09 登录页先例）；
   `variant="onRed"`（首页 `#join` 区）按设计稿还原为并排双按钮（实心白底 vs 半透明白描边）
   ——描边按钮本身即"次级操作"视觉语言，与 `onPaper` 场景的"平权双选"反例不冲突，两处按
   各自语境取舍，均已在组件注释披露。

## 5. 接线未改动证明

```
$ git status --short | grep -v apps/landing
(无输出)
```

全部改动物理限定在 `apps/landing/` 内。逐项核实零 diff：

```
$ git diff --stat -- apps/landing/src/app/api/knowledge/items/route.ts
(空)
$ git diff --stat -- apps/landing/src/lib/mock-knowledge-data.ts apps/landing/src/lib/mock-knowledge-service.ts \
    apps/landing/src/lib/mock-knowledge-types.ts apps/landing/src/lib/use-portfolio-items.ts \
    apps/landing/src/lib/recruitment-links.ts
(空)
```

未改动：mock BFF 路由与其消费的 mock service/data/types、`/portfolio` 取数 hook、招新跳转链接
目标（飞书表单/邀请码注册 URL 仍读 `NEXT_PUBLIC_*` 环境变量，未硬编码）。`RecruitmentCta.tsx`
仅新增视觉变体分支，两个 `href` 表达式与原实现字面一致。`packages/dto/src/generated/schema.ts`
在构建 `@mediahub/*` 依赖包时被自动重新生成过一次（内容与已提交版本逐字节相同，纯行尾符差异），
已 `git checkout --` 复原，未计入本次交付 diff。

## 6. 验证结果

**lint + build**（`node scripts/gates.mjs --frontend landing`，前置
`pnpm --filter "@mediahub/*" build`）：

```
GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\mediahub\\wt\\waveG-landing",
"steps":[{"name":"lint(landing)","pass":true,"key":"exit=0"},{"name":"build(landing)","pass":true,"key":"exit=0"}]}
```

**Playwright 视觉走查**（本卡自测，非正式 `verify-frontend-card` 验收，见 §7 待办）：
- 桌面 1440×900：首页全页截图、Hero/时间线局部放大截图核对字体渲染、字体自托管网络请求
  核对（零外部请求）。
- 移动 390×844：首页全页截图，顶栏/Hero/CTA 吸底按钮与移动原型版式核对。
- 交互抽查：作品墙视频格播放按钮 → `VideoPlayTrigger` 弹层正确弹出"showreel 播放区"诚实占位
  文案，关闭按钮存在于 DOM；`/join`、`/portfolio` 两页面渲染正常，`/portfolio` 的 mock 失效图
  正确触发 `PortfolioImage.tsx` 断裂态占位（"图片暂时无法加载"）。

## 7. 联调待办（不伪造，如实标注）

1. **works-cover 后端线交付后**：`/public/works` 带出封面 URL 字段时，在 `page.tsx` 的
   `TODO(works-cover 后端)` 标注处接入真实 fetch，传入 `<WorksWall items={...} />` 替换当前
   占位态；`lib/works-preview-types.ts` 的 `WorkPreviewItem` 形状已按预期字段定义好，理论上
   不需要改动。
2. **真实图片资产交付后**：Hero 场景光渐变、部门代表作卡、往期活动卡三处占位，替换为真实
   `<img>`/背景图，不影响现有文案/排版结构（见 §4-1）。
3. **正式 Playwright 桌面+移动交互验收**（`verify-frontend-card` 技能完整走查：hover 态、
   keyboard focus 态、reduced-motion、真机触控尺寸抽查等）——本卡已做的是自测走查，非正式
   验收关卡，需要单独一轮按该技能清单跑齐。
4. **`admin-console` 登录页 `?tab=invite` 深链**：`recruitment-links.ts` 头注释里记录的
   跨任务待办（登录页未读该参数），本卡未改动、原样保留待办记录。

## 8. 新增/改动文件清单

**新增**：`app/fonts.ts`、`components/BrandMark.tsx`、`components/ManifestoSection.tsx(+.module.css)`、
`components/VideoPlayTrigger.tsx(+.module.css)`、`components/WorksWall.tsx(+.module.css)`、
`lib/works-preview-types.ts`。

**改动**（视觉/结构，逻辑不变或按 §3/§4 披露的范围内变化）：`app/globals.css`、`app/layout.tsx`、
`app/page.tsx(+.module.css)`、`app/join/page.tsx(+.module.css)`、`app/portfolio/page.tsx(+.module.css)`、
`components/DepartmentsSection.tsx(+.module.css)`、`components/EventsSection.tsx(+.module.css)`、
`components/Hero.tsx(+.module.css)`、`components/JoinReasons.tsx(+.module.css)`、
`components/MemberHighlights.tsx(+.module.css)`、`components/PortfolioImage.module.css`、
`components/PortfolioWall.module.css`、`components/RecruitmentCta.tsx(+.module.css)`、
`components/SiteFooter.tsx(+.module.css)`、`components/SiteNav.tsx(+.module.css)`、`lib/site-content.ts`。
