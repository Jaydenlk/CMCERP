# DELIVERY-FONTS — mobile-portal 字体保真度返修

分支 `feature/fonts-fidelity`，基线 `dev=d82e483`。任务来源：用户直接指令——波G-mobile 收口时把设计交接文档
指定的真实字体擅自换成了系统字体栈，属于保真度违规（配色/字体是设计决策，实现方无权改动/降级/等效替代）。

设计基准：`E:\Agent program\CMC_ERP\新项目前端功能页面\MediaHub 设计交接文档.md` §1（字体系统表）+
`移动端-接力交接.dc.html`/`移动端-landing招新.dc.html`（两份移动端旗舰页原型，字重集合逐一比对取自这两份
原型的 `<link href="fonts.googleapis.com/css2?family=...">` 实际请求参数）。

## 1. 违规复核与修复方式

**确认的违规**：`packages/ui-mobile/src/tokens.ts` 的 `fontFamily*` 系列注释写明设计要求的真实字体
（Urbanist/Noto Serif SC/Noto Sans SC/Space Mono），但值全部是系统字体栈占位；全仓 `next/font` 零命中。
原实现给出的理由（"避免 next/font/google 构建期网络依赖风险"）不成立——`next/font/google` 恰恰是 Next.js
官方推荐的**构建期下载 + 自托管**方案，运行时零外部请求，正是用来消除对 Google Fonts CDN 的运行时依赖，
不引入它才是把风险留在了运行时（用户一眼看出英文字体不对，就是证据）。

**修复方式**：`next/font/google`（未离线降级，网络可达，构建期成功下载并自托管，详见 §3 证据）。

## 2. 五个字体角色与加载方式

| 角色 | 字体 | 加载方式 | CSS 变量 | 权重 | Google Fonts subset |
|---|---|---|---|---|---|
| 英文字标/logotype | **Caveat** | `next/font/google` | `--font-caveat` | 400, 700 | latin |
| 中文标题/展示 | **Noto Serif SC** | `next/font/google` | `--font-noto-serif-sc` | 700, 900 | latin |
| 英文正文/标签/数字 | **Urbanist** | `next/font/google` | `--font-urbanist` | 400, 500, 600, 700, 800 | latin |
| 中文正文 | **Noto Sans SC** | `next/font/google` | `--font-noto-sans-sc` | 400, 500, 700, 900 | latin |
| 元信息/编号 | **Space Mono** | `next/font/google` | `--font-space-mono` | 400 | latin |

全部在 `apps/mobile-portal/src/app/layout.tsx` 用 `next/font/google` 具名导入（`Caveat`/`Noto_Serif_SC`/
`Urbanist`/`Noto_Sans_SC`/`Space_Mono`），`variable` 选项绑定 CSS 变量，`display:"swap"`，挂在根 `<html
className={fontVariables}>` 上，全站组件（`globals.css` + `packages/ui-mobile` 消费的
`packages/ui-mobile/src/tokens.ts`）自动继承。

**权重集合来源**：逐一对齐两份移动端旗舰页原型 `<link>` 标签实际请求的 `:wght@` 参数
（`Caveat:wght@400;700&Noto+Sans+SC:wght@400;500;700;900&Noto+Serif+SC:wght@700;900&Space+Mono&
Urbanist:wght@400;500;600;700;800`），不多加也不少加——Space Mono 该 URL 未带 `:wght@`（即只请求默认
400），故只加载 400（不臆造 700 变体；`typography.weight.bold` 落在 Space Mono 文字上时按 CSS 就近匹配
规则回退到 400 权重字形本身，与原型自身的实际渲染行为一致）。

**subset 说明**：Noto Serif SC / Noto Sans SC 在 `next/font/google` 的 Google Fonts 元数据里可选 subset
仅有 `cyrillic`/`latin`/`latin-ext`/`vietnamese`（没有单独的"简体中文" subset 可选）——这是 Google Fonts
对 CJK 大字体家族的固定行为：CJK 表意文字不通过 subset 参数门控，`subsets` 只影响是否附带西文辅助字符集，
中文字形始终完整包含。已用 §3 的构建产物 unicode-range 实测验证（`U+4E00`"一"、`U+7684`"的" 等常用汉字
codepoint 确实在生成的 `@font-face` 规则里），不是靠猜。

## 3. 自托管证据（构建产物实测，非口头声明）

```
E:\Agent program\CMC_ERP\mediahub\wt\fonts\apps\mobile-portal> find .next -iname "*.woff2" | wc -l
211
```

**211 个 woff2 字体文件**落在 `.next/static/media/`（CJK 家族按 Google 标准 unicode-range 拆分成上百个小
文件，属预期行为，不是异常）。按字体家族统计 `@font-face` 规则数：

| 字体 | @font-face 规则数 |
|---|---|
| Noto Sans SC | 404（4 权重 × ~101 unicode-range 分片） |
| Noto Serif SC | 202（2 权重 × ~101 分片） |
| Urbanist | 10 |
| Caveat | 8 |
| Space Mono | 3 |

样例 `@font-face`（`.next/static/chunks/0aa5fj26ehfod.css`，路径已本地化，非外链）：

```css
@font-face{font-family:Caveat;font-style:normal;font-weight:400;font-display:swap;
  src:url(../media/da4b870ab52b3094-s.2rv_b6cm3-gtx.woff2)format("woff2");
  unicode-range:U+460-52F,U+1C80-1C8A,...}
...
.caveat_b5018213-module__qPhV6G__variable{--font-caveat:"Caveat", "Caveat Fallback"}
```

五个变量在构建产物里全部真实绑定（非声明未用）：

```
--font-urbanist:"Urbanist", "Urbanist Fallback"
--font-caveat:"Caveat", "Caveat Fallback"
--font-space-mono:"Space Mono", "Space Mono Fallback"
--font-noto-sans-sc:"Noto Sans SC", "Noto Sans SC Fallback"
--font-noto-serif-sc:"Noto Serif SC", "Noto Serif SC Fallback"
```

（`next/font` 额外生成的 `XXX Fallback` 系统字体度量覆盖面，用于减少字体换入时的布局抖动 CLS，是
`next/font/google` 的标准行为，不是我方额外引入的降级字体——真实字体永远排在 fallback 之前。）

**CJK 完整性抽查**（Noto Sans SC 某分片 unicode-range 含常用汉字 codepoint）：

```
unicode-range:...U+3001-3002,U+3042,...U+4E00,U+4E2D,U+65B0,U+65E5,U+6708-6709,U+70B9,U+7684,U+7F51...
```
（U+4E00=一，U+4E2D=中，U+65B0=新，U+65E5=日，U+7684=的，U+7F51=网——确认 subsets:["latin"] 配置下
中文字形仍完整随字体交付，不是被裁掉了。）

**零外部 CDN 引用**（运行时零网络请求，真正的"自托管"而非"引用 CDN"）：

```
E:\...\apps\mobile-portal> grep -rl "fonts.googleapis.com|fonts.gstatic.com" .next --include="*.css" --include="*.js" | wc -l
0
```

## 4. 中英混排 fallback 顺序

统一"英文字体在前、中文字体兜底"（浏览器按字符逐一在字体栈里找第一个含该字形的字体；顺序只决定拉丁字母/
数字用谁的字形，不影响中文能否显示——中文字符天然不在英文字体的字形表里，会自动落到栈内下一个中文字体）：

- `typography.fontFamily`（中文正文/基础）：
  `var(--font-urbanist), var(--font-noto-sans-sc), "PingFang SC", "Microsoft YaHei", sans-serif`
- `typography.fontFamilyDisplay`（中文标题/展示，纯中文场景，不混拉丁字体）：
  `var(--font-noto-serif-sc), "Songti SC", "SimSun", serif`
- `typography.fontFamilyNumeric`（英文正文/标签/数字）：
  `var(--font-urbanist), -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
- `typography.fontFamilyMono`（元信息/编号）：
  `var(--font-space-mono), ui-monospace, SFMono-Regular, "Courier New", monospace`
- `typography.fontFamilyBrand`（英文字标/logotype，**仅**用于此角色，不进正文/数字，新增 token）：
  `var(--font-caveat), cursive`

`apps/mobile-portal/src/app/globals.css` 的 `html, body` 基础 `font-family` 与 `typography.fontFamily`
同源同链（文件头注释已显式标注两处必须同步核对，沿用波G收口的既有纪律）。

## 5. 新增 `fontFamilyBrand` token 的说明（顺手修，登记不吞）

原 `tokens.ts` 注释声称"本包不含品牌字标场景"，因此没有给 Caveat 建 token。复核 mobile-portal 九个页面后
发现这个判断不准确：`(auth)/login/page.tsx` 的 `BrandHeader` 组件里，纯英文文本 `"MediaHub"` 作为登录页
H1 渲染，正是设计交接文档 §1 描述的"仅用于 MediaHub 英文字标/大标题点缀"场景，此前用的是普通正文字体
（无 Caveat、无品牌朱红），也是保真度缺口的一部分。补法：新增 `typography.fontFamilyBrand` token（值=
`var(--font-caveat), cursive`），只应用在这一处 H1（`fontFamily: typography.fontFamilyBrand` +
`color: colors.primary`，均为已有 token 的正确引用，不新增任何色值），字号维持原 `size.xl` 不变——本次
只纠正字体角色映射，不做视觉尺寸改动。除此之外的 8 个页面标题继续走 `fontFamilyDisplay`（Noto Serif SC），
未混淆。

## 6. 配色 token 零改动确认

```
$ git diff -- packages/ui-mobile/src/tokens.ts | grep -E "colors\.|#[0-9A-Fa-f]{6}"
（仅命中一行新增注释文字"配色应为品牌朱红 `colors.primary`"，非色值改动）
```

`colors` 对象（`primary`/`primaryDark`/`primaryPressed`/`primarySurface`/`secondary`/五档语义色/
`background`/`surface`/`foreground`/`muted`/`border`/`onPrimary` 等全部字段）逐字未动，`git diff` 里没有
任何一处 hex 值的增删。登录页新增的 `color: colors.primary` 是**引用**既有 token，不是新色值。

## 7. 接线未损证明

```
$ git diff --stat | grep -iE "route\.ts|api-client|session\.ts"
（0 命中）

$ git status -s
 M apps/mobile-portal/src/app/(auth)/login/page.tsx
 M apps/mobile-portal/src/app/globals.css
 M apps/mobile-portal/src/app/layout.tsx
 M packages/ui-mobile/src/tokens.ts
```

只有 4 个文件改动，全部是字体相关的 `fontFamily`/CSS 变量/next/font 声明；`route.ts`、
`real-*-api-client.ts`、`session.ts`、`mock-*-data.ts`、`feishu-env.ts` 零改动。未触碰
`packages/ui-desktop`、`apps/admin-console`、`apps/landing`（另两条并行线的范围）。

## 8. 验证结果

**lint+build**（`node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --frontend mobile-portal`）：

```
[gates] ✅ lint(mobile-portal) — exit=0
[gates] ✅ build(mobile-portal) — exit=0
GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\mediahub\\wt\\fonts",
"steps":[{"name":"lint(mobile-portal)","pass":true,"key":"exit=0"},
{"name":"build(mobile-portal)","pass":true,"key":"exit=0"}]}
```

前置：`corepack enable --install-directory <shim目录>` 进 PATH → `CI=true pnpm install
--no-frozen-lockfile` → `pnpm --filter "@mediahub/*" build`（workspace 包先出 dist，`@mediahub/ui-mobile`
的 tokens.ts 改动需重新 `tsc` 才能被 `mobile-portal` 的 build 消费到）。

**副作用清理**：`pnpm --filter "@mediahub/*" build` 顺带重跑了 `packages/dto` 的 `generate-types.mjs`，
在工作区留下一个纯行尾差异的 `schema.ts` "改动"（`git diff` 内容为空，`git status` 仍标记 M）——与本次
字体任务无关，已用 `git stash push -- packages/dto/src/generated/schema.ts` 还原到 dev 基线版本，不计入
本次交付 diff（§7 的 `git status -s` 输出即为清理后的最终状态，只有 4 个字体相关文件）。

**未做**：Playwright 桌面/移动真机视觉走查（按 docs/07 附录，前端卡 Playwright 实测需按
`verify-frontend-card` 技能人工走 + 全局串行令牌，非本次机械门禁范围；本次门禁只覆盖 lint+build）。

## 变更记录

- 2026-07-17：字体保真度返修首次交付。
