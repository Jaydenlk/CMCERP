# DELIVERY — gates.mjs `--frontend` 假失败陷阱修复（docs\31 §2-④）

分支：`fix/gates-frontend-rebuild`，off `dev@948d045`。
cwd：`E:\Agent program\CMC_ERP\mediahub\wt\g-gates-fe`

## ① 问题复述 + 读到的现状

**目标文件的真实位置**：`gates.mjs` 不在 `mediahub` git 仓库里，而在
`E:\Agent program\CMC_ERP\scripts\gates.mjs`（`mediahub` 的上一级、非 git 目录）。
脚本自己的头注释写明了原因："本脚本放在 git 仓库(mediahub)之外的项目根 scripts\ 下，
任何 worktree 都用绝对路径调用，不占用 dev 分支提交"。核实过：`mediahub/scripts/`
下只有 `prod-security-audit.mjs` 被 git 跟踪，`wt\g-gates-fe\scripts\` 里也没有
`gates.mjs`——它是所有 worktree 共用的一份外部脚本，改一次全体生效，本身设计上就不进
任何分支的 git 历史。

**修复前的 `--frontend` 分支逻辑**（改前）：
```js
if (opts.frontend) {
  const app = opts.frontend;
  const lint = run(`lint(${app})`, "pnpm", ["--filter", app, "lint"], { shell: true });
  record(`lint(${app})`, lint.code === 0, ...);
  const build = run(`build(${app})`, "pnpm", ["--filter", app, "build"], { shell: true });
  record(`build(${app})`, build.code === 0, ...);
}
```
直接对目标 app 跑 `lint` 和 `build`，**从不重建 `packages/*` workspace 包**。
`dist/` 被 gitignore、fresh worktree/未重建场景下要么整体缺失要么是旧的，
目标 app 的 `.d.ts`/编译产物过期或缺失，会让门禁：
- 误报失败（如 admin-console 依赖的 `@mediahub/ui-*` 用了旧类型触发 `useContext`/`useState` null）；
- 或更隐蔽地"假通过"（类型检查绕开了真实改动）。

**docs 里已有的文字提醒**（脚本此前未强制执行）：
- `docs\07-夜间派工与续跑手册.md` 附录第 105 行：
  > 2. **workspace 包先构建**：`pnpm --filter "@mediahub/*" build`（内含 dto 的 generate+tsc；
  > 跳过此步三前端 build 会报 useContext/useState null）。
- `docs\00-总纲.md` 第 366 行（2026-07-16 凌晨合批教训，已固化进 docs\07）：
  > 审计员"三前端 build 全挂"…全部为环境操作错——…`gates.mjs --frontend` 必须带 app 名参数
  > （裸用会静默落回 API 管线）…fresh worktree 跑前端验证前须 corepack shim 进 PATH
  > （包 build 脚本裸调 pnpm）+ `pnpm --filter "@mediahub/*" build` 前置。
- `docs\31-上线就绪缺口清单.md` §2 第 4 条：本任务的原始诊断条目，确认 root cause 及"脚本未强制"。

## ② 改动：gates.mjs 具体怎么插重建步骤

文件：`E:\Agent program\CMC_ERP\scripts\gates.mjs`（`--frontend` 分支，约第 87–115 行）。

在对目标 app 跑 `lint`/`build` **之前**，强制插入一步
`pnpm --filter "@mediahub/*" build`（重建全部 7 个 workspace 包：
`api-client`/`config`/`dto`/`field-types`/`ui-desktop`/`ui-mobile`/`ui-shared`）：

```js
if (opts.frontend) {
  const app = opts.frontend;
  const pkgBuild = run(
    `build(workspace packages)`,
    "pnpm", ["--filter", "@mediahub/*", "build"],
    { cwd: root, shell: true },
  );
  record(
    `build(workspace packages) [前置：防过期 dist 掩盖/误报类型错误]`,
    pkgBuild.code === 0, `exit=${pkgBuild.code}`, pkgBuild.out,
  );
  if (pkgBuild.code !== 0) {
    console.error(`[gates] ❌ workspace 包重建失败…停止：不再对 ${app} 跑 lint/build，
      因为其结果会建立在过期/不完整的 packages/*/dist 上，无论 pass 还是 fail 都不可信。`);
  } else {
    const lint = run(`lint(${app})`, "pnpm", ["--filter", app, "lint"], { shell: true });
    record(`lint(${app})`, lint.code === 0, ...);
    const build = run(`build(${app})`, "pnpm", ["--filter", app, "build"], { shell: true });
    record(`build(${app})`, build.code === 0, ...);
  }
}
```

关键设计点（对齐任务纪律"强制、不可跳过；不能吞错；不能为了过而放宽判据"）：
- **无 flag 可关**：没有加 `--skip-pkg-build` 之类的旁路开关，`--frontend` 一律先跑这一步。
- **fail-fast，不吞错**：workspace 包重建失败（非零退出码）时，`record(...)` 照实记一条
  失败步骤，然后**不再**对目标 app 跑 lint/build（跑了也只会在过期/半成品 dist 上产生
  无意义的 pass 或 fail），脚本末尾统一的 `pass = steps.every(s => s.pass)` 逻辑自然让
  整个 `--frontend` 门禁判 FAIL、`process.exit(1)`——没有特判放行。
- **没有放宽既有判据**：`lint(app)`/`build(app)` 本身的 pass 条件（`exit code === 0`）完全不变，
  只是把它们建立在新鲜产物之上；新增的 `build(workspace packages)` 步骤同样是硬性
  `exit code === 0` 判据，失败即整体 FAIL，是更严格而非更松。
- 顶部 usage 注释（`--frontend <app>` 说明）同步更新，说明这一步是强制前置、会防
  `useContext`/`useState null` 这类假失败/假通过，并引用 docs\00/07/31 §2-④ 出处。

**`run-tests.mjs` 检查结果**：`mediahub/apps/api/scripts/run-tests.mjs` 是纯 Jest
测试编排脚本（含 win32 反斜杠折叠、两段式回归编排等），`grep -n "frontend"` 零命中——
里面**没有**平行的前端门禁路径，不存在，不是假设跳过，是确认过没有。因此本任务未改动
`run-tests.mjs`。

## ③ 真验证据

环境前置：fresh worktree 无 `node_modules`，先 `pnpm install`（8.2s，666 包，非改动，
按任务说明这是前置）。

**验证 1 — 正常状态下，修复后的门禁先重建包再验 app（mobile-portal，是三个前端里最小的，
29 个 src 文件）**：

```
$ node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --frontend mobile-portal

[gates] ▶ build(workspace packages): pnpm --filter @mediahub/* build
[gates] ✅ build(workspace packages) [前置：防过期 dist 掩盖/误报类型错误] — exit=0

[gates] ▶ lint(mobile-portal): pnpm --filter mobile-portal lint
[gates] ✅ lint(mobile-portal) — exit=0

[gates] ▶ build(mobile-portal): pnpm --filter mobile-portal build
[gates] ✅ build(mobile-portal) — exit=0

GATES_RESULT_JSON:{"pass":true,"root":"...\\wt\\g-gates-fe","steps":[
  {"name":"build(workspace packages) [前置：防过期 dist 掩盖/误报类型错误]","pass":true,"key":"exit=0"},
  {"name":"lint(mobile-portal)","pass":true,"key":"exit=0"},
  {"name":"build(mobile-portal)","pass":true,"key":"exit=0"}]}
```
①先跑了 `pnpm --filter "@mediahub/*" build`（第一步，独立记为一个 gate step）②目标
app 的 lint+build 都 exit=0，门禁 `pass:true`。

**验证 2 — 反证 + 自愈（更硬的证据：证明"不这么修就会假失败"是真的，不是臆测）**：

1. 把全部 7 个 workspace 包的 `dist/` 删掉（`rm -rf packages/*/dist`），模拟
   "fresh worktree / 未重建" 的真实场景（这正是本任务要防的状态，全程未碰任何
   `packages/*/src` 源文件，只删构建产物）。
2. 在这个状态下，**绕开修复**，直接模拟旧版门禁的行为 `pnpm --filter mobile-portal build`：
   ```
   Module not found: Can't resolve '@mediahub/ui-mobile'
   > 5 | import { BigButton, Card, colors, spacing, typography } from "@mediahub/ui-mobile";
   Module not found: Can't resolve '@mediahub/ui-shared'
   > 12 | import { useChatWidget } from "@mediahub/ui-shared";
   ...
   [ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL] mobile-portal@0.0.1 build: `next build`
   Exit status 1
   ```
   **复现成功**：应用源码本身完全没问题，仅因 workspace 包产物缺失就整体假失败——
   与诊断一致（比 docs 记录的 `useContext null` 更彻底的一种同根变体：这里是
   `Module not found`，因为 dist 是彻底缺失而非仅过期；两者根因相同）。
3. 在**同一个被破坏的状态**上跑修复后的门禁：
   ```
   $ node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --frontend mobile-portal

   [gates] ▶ build(workspace packages): pnpm --filter @mediahub/* build
   [gates] ✅ build(workspace packages) [前置：防过期 dist 掩盖/误报类型错误] — exit=0

   [gates] ▶ lint(mobile-portal): pnpm --filter mobile-portal lint
   [gates] ✅ lint(mobile-portal) — exit=0

   [gates] ▶ build(mobile-portal): pnpm --filter mobile-portal build
   [gates] ✅ build(mobile-portal) — exit=0

   GATES_RESULT_JSON:{"pass":true, ...}
   ```
   门禁自动先重建了 7 个 workspace 包（`exit=0`），再验 `mobile-portal`，全绿。
   证明修复真实生效：同一个"坏"状态，旧行为假失败，新行为自愈后真通过。

**没验的部分（如实说明）**：
- 只挑了 `mobile-portal` 一个 app 实跑；`admin-console`/`landing` 未逐一重跑（任务
  允许"挑一个"，且三者共用同一段 `--frontend` 分支逻辑，无 app 特判分支，机制上
  对三者等价——但没有逐一实跑不代表"验证过 admin-console/landing"，特此声明）。
- `pkgBuild.code !== 0`（workspace 包本身构建失败）的 fail-fast 分支，是审代码确认
  的确定性 if/else 分支逻辑（无副作用、无隐藏路径），**没有**用人工造出一个真实失败的
  workspace 包来触发它做端到端实跑——因为要制造真失败需要改 `packages/*/src` 里的
  源码或 tsconfig，属于"碰产品代码"，任务纪律不允许，所以选择代码审查代替实跑验证
  这一条分支。
- 未跑后端全量 gates/集成测试（按任务要求，与本任务无关，未跑）。
- Playwright 桌面/移动实测未跑（`--frontend` 门禁本身设计上就不含这步，见脚本注释，
  按技能 `verify-frontend-card` 人工走，超出本任务范围）。

## ④ 确认没碰产品代码

- 唯一编辑的文件：`E:\Agent program\CMC_ERP\scripts\gates.mjs`（门禁脚本本身，非
  `mediahub` git 仓库内文件）。
- `run-tests.mjs` 只读未改（确认无平行前端门禁路径，见②）。
- 验证过程中 `pnpm --filter "@mediahub/*" build` 的 `dto` 包 `generate` 步骤把
  `packages/dto/src/generated/schema.ts` 标记为 modified（`git status` 显示 `M`），
  `git diff` 核实为**纯 EOL（LF/CRLF）噪声、零内容差异**（K-2 生成物不变式本该零 diff，
  这里连内容都没变，只是行尾符标记），已用 `git checkout -- packages/dto/src/generated/schema.ts`
  还原，`git status --short` 复核为空、干净。
- `rm -rf packages/*/dist` 只删了 gitignore 掉的构建产物（非源码），且验证结束时
  已被同一条门禁命令自动重建复原（`dist/` 现处于"存在且新鲜"状态，与验证前一致）。
- 未修改任何 `apps/*/src` 或 `packages/*/src` 下的产品/前端源码。

## 关于 git commit 的说明

`gates.mjs` 按其自身设计**不在** `mediahub` git 仓库范围内（见①），因此这次修复
在 `mediahub` 仓库里没有对应的 diff 可提交——`git status` 已确认 worktree 干净，
唯一要提交的是本交付文档本身（记录改了什么、在哪、怎么验的，供审计追溯）。
