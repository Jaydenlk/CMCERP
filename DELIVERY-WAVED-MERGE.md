# DELIVERY — 波D(org/privacy)前端合并入 波G-admin 导航结构

分支 `feature/waveD-rebase`，基线 dev = `1cd6c37`（已含波G-admin 视觉收口），合入
`feature/waveD-frontend` = `dc48c04`（org+privacy 前端，17 个新 route/页面）。
`git merge dc48c04 --no-commit --no-ff`，1 处冲突（`DashboardNav.tsx`），已调和。

## 1. 冲突调和方式

**冲突文件**：`apps/admin-console/src/components/DashboardNav.tsx`（4 处 `<<<<<<<` 标记，
分别在头注释与 `NAV_ITEMS` 数组两处）。

**两边内容**：
- HEAD（波G-admin，已在 dev）：把导航从"顶部横排纯文字"重构为"`Sidebar`
  组件（左侧竖排，图标+文字+分组）"，`NAV_ITEMS` 是 `Array<Omit<SidebarItem,
  "active">>`，每项带 `icon`（24×24 viewBox 线性 SVG）与可选 `group`。
- `dc48c04`（波D）：在重构前的旧结构（`Nav`/`NavItem`，`Omit<NavItem,
  "active">[]`，纯 `{label, href}` 无图标无分组）上追加了两项：
  `{ label: "成员管理", href: "/org/members" }` /
  `{ label: "数据与隐私", href: "/privacy" }`。

**调和结果**：采用 HEAD（波G-admin）的 `Sidebar` 结构为骨架（结构性冲突，两边
不能字面合并——旧 `NavItem`/新 `SidebarItem` 类型不同、`Nav`/`Sidebar` 组件不同），
在其 `NAV_ITEMS` 数组末尾追加波D 的两个新入口，补全其在新结构下缺失的
`icon`/`group` 字段（波D 提交时波G-admin 的 Sidebar 重构尚未合入，其原始 diff
不含图标/分组是历史原因，非需要保留的设计意图——其 commit message 本身也写明
"同'招新管理'先例"，即认可放入既有分组体系）：

- `成员管理` → `/org/members`，`group: "管理 / 配置"`
- `数据与隐私` → `/privacy`，`group: "管理 / 配置"`

**分组依据**：`管理 / 配置` 分组目前收纳"通知规则""招新管理"，共同点是"治理/
配置类职能，非日常高频业务流"（区别于任务/审批/设备等日常操作项）。"成员管理"
（名录/技能/角色任命）与"数据与隐私"（审计日志/留存配置/隐私自查）同属此类，
即使访问门槛不同（`成员管理` 是 `ST|DH+` 全员可见，非仅管理层），分组依据是
**职能类型而非权限档位**——`招新管理` 同样非管理层专属（报名审批面向全体审批
责任人）却仍在该分组，先例一致。放入该分组不改变任何 `href`/权限判断/
`computeActiveHref` 最长前缀高亮逻辑。

**图标设计**：两份旗舰页原型（`工作台首页.dc.html`/`任务详情.dc.html`）先于
波D 的 org/privacy 模块存在，未覆盖这两个新入口，故按既有 11 项图标的同一
视觉语言（`viewBox 0 0 24 24`，`stroke="currentColor"`，`strokeWidth 1.7`，
`strokeLinecap/Linejoin round`，纯装饰无业务语义，与 `Icon()` 包装函数已有
约定完全一致）手绘补齐，与"借还审批"当初"原型无对应图标，类比替代"同一处理
原则：
- **成员管理**：双人像（大圆+身体 前景、小圆+半身 背景），区别于"招新管理"
  的单人+职级符号，语义为"团队/名录"而非"招募单人"。
- **数据与隐私**：盾牌轮廓内嵌一把锁，通用数据保护语义，呼应审计日志/留存
  配置/隐私自查三个子页面的共同主题。

图标本身不含任何色值——描边色继承 `currentColor`（跟随 `Sidebar.tsx` 当前态
`--color-primary`/`--color-muted-foreground`），未新增/未改动任何 token。

**净效果**（`git diff --cached -- .../DashboardNav.tsx` 核对，见下）：对 dev
基线（1cd6c37）的 `DashboardNav.tsx` 是**纯增量 diff**（只有 `+`，零 `-`）——
波G-admin 的 `Sidebar`/图标/首页项/既有 11 项分组，逐字节保留，未删改一行；
波D 的两个新入口按上述方式补全 `icon`/`group` 后原样落地。两边诉求都满足。

```
diff --git a/apps/admin-console/src/components/DashboardNav.tsx b/apps/admin-console/src/components/DashboardNav.tsx
@@ -38,6 +38,19 @@   （头注释：追加 D1-ORG/D1-PRIVACY 调和说明，波G 注释原文一字未动）
+// D1-ORG/D1-PRIVACY 增量（与波G 视觉收口调和）：...
@@ -176,6 +189,31 @@ const NAV_ITEMS = [ ... ]（数组：追加两项，既有 11 项一字未动）
+  { label: "成员管理", href: "/org/members", group: "管理 / 配置", icon: (...) },
+  { label: "数据与隐私", href: "/privacy", group: "管理 / 配置", icon: (...) },
```

## 2. 换肤核对（Warm Editorial，非旧配色）——含发现并修复的违规

**方法**：静态扫描 org/privacy 全部页面（`org.module.css`/`privacy.module.css`/
7 个 `page.tsx`/`PrivacyTabs.tsx`），核对两件事：①有无绕过 `var()` 的裸 hex；
②所有 `var(--color-x, ...)` 引用的 token 名是否存在于 `globals.css :root`
（波G-admin 落地的 Warm Editorial 单一源），排除"引用了不存在的旧 token 名、
静默退回旧兜底色"的隐蔽问题。

**发现的违规（合并前波D 原始代码就存在，非本次引入）**：
- `org.module.css` 225-226 行、`privacy.module.css` 113-114 行：
  `.messageBanner[data-tone="success"]` 用**裸写死** `background:#dcfce7;
  color:#15803d;`（Tailwind green-100/green-700），完全绕过 token，不随
  `:root` 换肤——这正是用户红线担心的"旧配色残留"实例，波D 提交时波G-admin
  的 Warm Editorial token 源尚未落地，写死是当时唯一选择，合并后必须纠正
  为消费 token（**改的是"消费方式"，不是配色值本身**——Warm Editorial 的
  success 语义色 `--color-success:#2c7a4b`/`--color-success-bg:#e5f0e7` 是
  波G-admin 已经决定好的设计值，我只是让这两处引用它，没有另定义/另选一个
  新颜色）。
- 另有 8 处 `var(--color-x, #旧hex)` 形式的**兜底值**（`--color-muted,
  #e8ecf1` / `--color-destructive, #dc2626` / `--color-accent, #0369a1` /
  `--color-destructive-bg, #fef2f2` / `--color-warning-bg, #fffbeb` /
  `--color-warning-strong, #92400e`，均是旧 enterprise-blue 配色的遗留值）——
  **这些不是活跃渲染 bug**（`:root` 里对应 token 都已定义为 Warm Editorial
  值，`var()` 的 fallback 只在自定义属性完全不可解析时才会生效，正常渲染
  路径下从不触发），但与波G-admin `DELIVERY-WAVEG-ADMIN.md` §5 明确记录的
  "所有 `var(--color-x, #旧hex)` 形式的兜底值同步更新为 Warm Editorial 等值"
  这条已执行于全部 25 个既有页面的规则不一致，属于波D 两个新模块遗留的
  同类残留，一并对齐修复（**同样是替换兜底值为已定型的 Warm Editorial 值，
  未改变任何 token 语义或数值**）。

**修复**（仅 `apps/admin-console/src/app/(dashboard)/{org,privacy}/*.module.css`
两个文件，共 16 处）：
| 位置 | 修复前 | 修复后 |
|---|---|---|
| org.module.css:225-226 / privacy.module.css:113-114 | `#dcfce7` / `#15803d`（裸写死） | `var(--color-success-bg, #e5f0e7)` / `var(--color-success, #2c7a4b)` |
| `--color-muted` 兜底 | `#e8ecf1` | `#ede6da` |
| `--color-destructive` 兜底（×5） | `#dc2626` | `#c0392b` |
| `--color-accent` 兜底（×3） | `#0369a1` | `#d8452b` |
| `--color-destructive-bg` 兜底（×2） | `#fef2f2` | `#f3ddd7` |
| `--color-warning-bg` 兜底 | `#fffbeb` | `#f4e6c9` |
| `--color-warning-strong` 兜底 | `#92400e` | `#8a5a00` |

**核对：修复后 org/privacy 零裸 hex，全部 token 名存在于 `:root`**：

```
$ grep -rEn "#[0-9A-Fa-f]{3,8}" org.module.css privacy.module.css
# 结果：全部 16 处均已是 var(--color-x, Warm-Editorial等值) 形式，零裸写死

$ 提取 org/privacy 全部 tsx+css 引用的 --color-* token 名（去重）：
--color-accent / --color-border / --color-card / --color-destructive /
--color-destructive-bg / --color-foreground / --color-muted /
--color-muted-foreground / --color-success / --color-success-bg /
--color-warning-bg / --color-warning-strong
# 逐一核对 globals.css :root（27 个 --color-* 定义）—— 12 个全部命中，
# 无一是"引用了 root 里不存在的旧 token 名"这类隐蔽问题。
```

**结论**：org/privacy 页面合并后**真实换上 Warm Editorial 皮肤**——不存在
"消费了不存在的 token 静默退回旧色"的情况，且已消灭仅有的两处真正绕过
token 的写死旧配色（Tailwind green，非"深蓝"，但同属需要纠正的旧配色残留）。

## 3. 字体继承核对

静态扫描确认：`org.module.css`/`privacy.module.css`/全部 7 个 org/privacy
`page.tsx`/`PrivacyTabs.tsx` 中 **`font-family`/`fontFamily` 出现次数为 0**——
零局部覆盖，意味着全部标题/正文 100% 走 `globals.css` 的全局级联规则：

```
body { font-family: var(--font-sans); }        /* → Noto Sans SC 正文 */
h1, h2, h3 { font-family: var(--font-display); } /* → Noto Serif SC 标题 */
```

org/privacy 页面内 `<h1>`（成员管理/数据与隐私/角色任命 页标题）与 `<h2>`
（基础资料/技能标签/变更状态/角色任命历史/任命新角色/留存分类卡标题）全部
是裸 `<h1>`/`<h2>` 标签 + 不含 `font-family` 的 CSS Module 类名，自动继承
`--font-display`（Noto Serif SC），与波G-admin 25 个既有页面同一路径。

数字方面：`.numeric`（→ `--font-numeric`/Urbanist）与 `.mono`（→
`--font-mono`/Space Mono）在 `globals.css` 中明确是**可选择性挂载**的工具类
（"页面可选择性挂载 `.mono` 类名...不强制所有 `<code>` 使用"），并非全站数字
强制项——25 个既有页面中也只有部分数值字段（`summaryValue`/`rankScore`/
`taskNo` 等"强调型"数值）挂载了它。org/privacy 页面未挂载 `.numeric`/`.mono`
不构成继承缺陷（无覆盖即无冲突，默认走 body 的 `--font-sans`，其 Latin
字形走 Noto Sans SC 兜底，视觉上无断裂），且是否补挂这类**可选**强调类属于
新增视觉处理而非"继承修复"，超出本卡"结构合并 + 违规残留修复"授权范围，
未动。

## 4. 接线未损证明

```
$ git diff --cached --stat（对比合并前 dev=1cd6c37）
24 files changed, 2745 insertions(+), 0 deletions(-)
```

- 全部 11 个 `route.ts` 条目在 `git status` 中均为 `A`（新增，见 §1 结论，
  波D 原有交付物，本卡未新增/未修改任何一个）。
- `git diff --cached --stat | grep -iE "api-client|real-session|real-.*-client"`
  → 空，零命中。
- 唯一 `M`（修改）文件是 `DashboardNav.tsx`，且对 dev 基线是纯增量 diff
  （见 §1，只有 `+` 无 `-`）。
- `apps/api`、`apps/landing`、`apps/mobile-portal`、`packages/ui-mobile`、
  `packages/ui-shared` 零改动（本次 `git status --short` 未出现任何以上
  路径条目）。

## 5. 验证结果

- `pnpm --filter "@mediahub/*" build` → 7/7 包（`config`/`dto`/`field-types`/
  `ui-shared`/`api-client`/`ui-desktop`/`ui-mobile`）全部 Done，零报错。
- `node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --frontend admin-console`
  → `GATES_RESULT_JSON:{"pass":true,"steps":[{"name":"lint(admin-console)","pass":true,"key":"exit=0"},{"name":"build(admin-console)","pass":true,"key":"exit=0"}]}`
- `pnpm --filter admin-console test` → **8 test suites / 32 tests，全绿**
  （与波G-admin 基线、波D 自报数一致——波D 未新增契约测试文件，只回归验证
  既有 32 条，故合并后数字不变，如实报告，非漏跑）。

## 6. 未涉及范围（按铁律）

未碰：`route.ts`（全部，含波D 新增的 11 个，只做冲突合并落地，零改动其
内容）、`lib/real-session.ts`、`lib/real-*-api-client.ts`、`apps/api`、
`apps/landing`、`apps/mobile-portal`、`packages/ui-mobile`、
`packages/ui-shared`、任何一个已定型的 Warm Editorial token **数值**
（本次改动的 16 处 CSS 兜底/裸色替换，全部替换为 `globals.css :root` 里
已经存在的 Warm Editorial 数值，未新增/未修改/未等效替代任何色值或字体）。
