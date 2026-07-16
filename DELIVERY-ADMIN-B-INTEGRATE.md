# DELIVERY — admin-b-integrate（波B admin-console 4分支整合）

版本：v1.0（2026-07-17）
分支：`feature/admin-b-integrate`，基线 `dev@8f5b73f`（含 G42/波P）
worktree：`E:\Agent program\CMC_ERP\mediahub\wt\admin-b-integrate`

## 0. 结论

4 条已审计 PASS 的 admin-console 波B 分支全部合入，仅在预期的 RECONCILE-1 两文件产生冲突并已按登记方案解决（真接线 + secure cookie 均保留）。合并树 `pnpm --filter admin-console lint`、`build`、`test` **全部 exit 0**，G45 Suspense 组合验证通过（这正是之前单分支过不了的组合点，合并后过）。mock 收尾：删除 3 个已确认零消费者的 auth mock 文件；`mock-session.ts` 因 `proxy.ts` 仍在用而保留；`mock-task-service.ts` 因 G48 后端缺口未清偿仍有 3 处真实 import（batch-dispatch/batch-token），登记不动。

## 1. 四分支合并

逐个 `git merge --no-ff` 到 `feature/admin-b-integrate`，全部按 commit hash 核对与任务卡一致：

| 分支 | commit | 合并方式 | 冲突 |
|---|---|---|---|
| B-AUTH | `b885622` | `git merge --no-ff` → `fe55bc5` | **有**（feishu/callback/route.ts，见§2）；invite-code/register/route.ts 自动三方合并成功（未冲突，但需核实结果，见§2） |
| B-PROJECT | `8f394e2` | `git merge --no-ff` → `3715a27` | 无 |
| B-TASK | `9c4f46a` | `git merge --no-ff` → `996b9f5` | 无 |
| B-RECRUIT | `a3602ad` | `git merge --no-ff` → `fba38f5` | 无 |

四分支合入的 route 文件互不重叠（各自 6/3/3(+批量2)/8 route），与 docs/23 §3/§4 的"零冲突可并行"结论一致。合并顺序 AUTH→PROJECT→TASK→RECRUIT，与任务卡列出顺序一致。

B-RECRUIT 合并自带删除 `mock-recruitment-service.ts`/`mock-recruitment-data.ts`（其自身交付内容，未额外处理）。

## 2. RECONCILE-1（波P↔B-AUTH cookie 冲突）处置

**背景**：dev（含波P）的 `auth/feishu/callback/route.ts` 与 `auth/invite-code/register/route.ts` 是波P 加了 secure cookie 的 mock 版；B-AUTH 把这两个文件改成真后端接线版（转发 `apiInternalBaseUrl()`，写 `REAL_SESSION_COOKIE_NAME`）。

**`feishu/callback/route.ts`**：Git 产生真实冲突标记（HEAD=mock+secure cookie vs incoming=真接线版**缺 secure**）。手工解决为 B-AUTH 的真接线函数体（`async function GET`、`fetch(apiInternalBaseUrl()...)`、`REAL_SESSION_COOKIE_NAME`、`needsRegistration` 分支处理）+ 插入波P 的 `secure: process.env.NODE_ENV === "production"` 注释与字段到 cookie 选项对象中，与 `dev-login/route.ts` 既有模式逐字对齐。

**`invite-code/register/route.ts`**：Git 三方合并**自动成功**（未产生冲突标记）。核实结果：合并产物是 B-AUTH 的真接线版本（`fetch` 转发 + `REAL_SESSION_COOKIE_NAME`）**已包含** `secure: process.env.NODE_ENV === "production"` 字段——查证 B-AUTH 分支自身该行原本不存在 `secure` 字段（`git show feature/wireB-auth:...` 核实），是 3-way 合并把波P 加在 dev 侧的这一行自动叠加进来。

**逐字核对两个文件最终 cookie 属性**（均已确认与波P/dev-login 基准一致）：
```ts
response.cookies.set(REAL_SESSION_COOKIE_NAME, ..., {
  httpOnly: true,
  sameSite: "lax",
  // 波P⑤生产配置安全检查：见 ../dev-login/route.ts 同名字段注释——
  // 按 NODE_ENV 而非硬编码 true，兼容本地明文 HTTP 联调。
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: 60 * 60 * 8,
});
```
`httpOnly`/`sameSite`/`secure`/`path`/`maxAge` 五项与波P 版本、`dev-login/route.ts` 基准完全一致，无一项丢失；真接线（`fetch` upstream、`REAL_SESSION_COOKIE_NAME`、状态码透传）也完整保留。**结论：真接线 + secure cookie 两者都在，无遗漏。**

## 3. Suspense 组合验证

- `tasks/batch/[action]/page.tsx`（B-TASK 修）与 `recruitment/applications/batch/page.tsx`（B-RECRUIT 修）合并后均保留 `<Suspense>` 包裹 `useSearchParams()` 的内层组件（`grep useSearchParams` 全仓仅这两处，均已包 Suspense，无遗漏点）。
- `git grep` 确认 admin-console 全仓 `useSearchParams` 仅这 2 处，无第三方未修文件。
- 叠加 B-AUTH 把 `(dashboard)/layout.tsx` 改真 `readRealCurrentUser`（真实 `GET /auth/me` 转发）后，触发 Next16 静态预渲染路径 → **这正是 G45 记录的"组合才会炸"的场景**。
- 合并树 `pnpm --filter admin-console build` **exit 0**，构建日志无 G45 报错，62 个静态页全部生成成功，无 useSearchParams/Suspense 相关报错。

## 4. Mock 收尾

**已删除**（`git rm`，确认零消费者后处理）：
- `apps/admin-console/src/lib/mock-role.ts` —— `git grep "from ['\"].*mock-role['\"]"` 全仓 0 命中。
- `apps/admin-console/src/lib/mock-auth-service.ts` —— `git grep "from ['\"].*mock-auth-service['\"]"` 全仓 0 命中。
- `apps/admin-console/src/lib/mock-auth-data.ts` —— 唯一消费者是 `mock-auth-service.ts`（已删），删除后全仓 0 命中。

**确认保留**（仍有真实消费者，非造假兜底）：
- `apps/admin-console/src/lib/mock-session.ts` —— `proxy.ts`（角色路由守卫中间件）仍 `import { SESSION_COOKIE_NAME } from "./lib/mock-session"`，做"mock cookie 或 真实 JWT cookie 任一存在即放行"的双轨门禁判断（AUDIT-WIRE-A.md §4.1 遗留设计，未迁移路由仍依赖 mock cookie 语义）。`proxy.ts` 不在本次 4 分支范围内，未动。`layout.tsx`/`home/page.tsx` 已确认只 import `real-session.ts`，不再消费 mock-session（仅注释提及）。
- `apps/admin-console/src/lib/mock-task-service.ts` —— `tasks/batch-dispatch/route.ts`、`tasks/batch-token/route.ts`、及其 contract spec 仍真实 `import { validateBatchToken, consumeBatchToken }`。根因：G48（docs/14 §4 台账）—— `TaskBatchTokenStore` 后端从未接 HTTP controller，token 生产/存储链未端到端接通，B-TASK-BFF 无法真接线，诚实保留 mock（非本次范围，登记不动）。

**验证命令与结果**：
```
git grep "mock-.*-service" apps/admin-console/src/app/api
```
14 处命中（11 文件）。精确甄别（`import`/`from` 语句 vs 注释提及）：
- **真实 import**：仅 3 处，全部指向 `mock-task-service.ts`（`tasks/batch-dispatch/route.ts` ×2、`tasks/batch-token/route.ts` ×1、`tasks/batch-dispatch/route.contract.spec.ts` ×1，均在 G48 阻塞范围内，登记不动）。
- **其余 10 处**均为历史迁移说明性注释（如 `projects/route.ts`"内部实现从'调 mock-project-service'改为转发真实端点"、`tasks/route.ts` 同类），或位于本次 4 分支完全未触碰的其它波次模块（`contribution`/`dashboard`/`equipment`/`knowledge`/`notification`/`schedule`——分属其它波B批次，非本次整合范围，未动）。

**已知遗留（非阻塞，登记）**：`mock-session.ts` 顶部注释仍提及"本文件与 `mock-auth-data.ts`/`mock-auth-service.ts` 共同构成该 mock 层"——这两个文件已删，注释轻微过时（不影响功能/类型），未在本次范围内修订（`docs/15 §1` 铁律6 scope 手术刀：该文件本体不在本次 4 分支改动范围，仅注释是否同步更新留给后续接手 `mock-session.ts` 退场的批次一并处理）。

## 5. 验证结果

环境：`corepack enable --install-directory <scratchpad>` 进 PATH；`CI=true pnpm install --no-frozen-lockfile`（8.3s，666 packages，lockfile up-to-date）；`pnpm --filter "@mediahub/*" build`（7 workspace 包全绿）。

- `git status -s -- packages`：先出现 `packages/dto/src/generated/schema.ts` 一行 modified，核实为纯 CRLF/LF 行尾差异（`git diff` 内容为空、`git diff -w` 同样为空），**非真实生成物漂移**，已 `git checkout --` 复原，K-2 不变式确认成立（无真实 diff）。
- `pnpm --filter admin-console lint` → **exit 0**（`eslint .` 无输出，无 warning/error）。
- `pnpm --filter admin-console build` → **exit 0**（Next.js 16.2.10 Turbopack，"Compiled successfully"，TypeScript 通过，62 静态页全部生成，无 G45 报错）。
- `pnpm --filter admin-console test` → **8 suites / 30 tests 全部 passed，0 fail，0 skip**。
- `git grep "mock-.*-service" apps/admin-console/src/app/api` → 14 命中/11 文件，精确甄别后仅 3 处真实 import（均在 G48 阻塞范围，见§4）。

## 6. 铁律遵守声明

- 只在 admin-console 范围整合 + 必要 mock 删除（3 个已确认零消费者文件），未碰后端/其它 app/其它波次。
- 冲突只出现在 RECONCILE-1 登记的 2 个 auth 文件，无其它路由文件冲突。
- 未做向后兼容删冗余堆叠；TypeScript strict 全程未引入 any；未造假兜底（mock-task-service 保留有明确后端缺口根因，非偷懒）。

## 7. 待办（不在本次范围）

- **Playwright 真机联调**：本次未做，需单独排期。范围至少覆盖：B-AUTH 登录/登出/飞书回调全站门禁真机走查（docs/23 §4 标注"是，全站门禁"）、B-RECRUIT 招新 8 route 真机、B-PROJECT board 聚合渲染核验、B-TASK approvals+batch 真机（batch-dispatch/batch-token 因 G48 阻塞暂只能验证契约层，无法端到端真机触发批量派发）。
- **G48 后端缺口**：`TaskBatchTokenStore` 未接 HTTP controller，阻塞 batch-dispatch/batch-token 完全真接线，`mock-task-service.ts` 因此仍不能删除。
- **G46 后端缺口**：项目 `memberCount`/设备预留关联无后端来源，B-PROJECT 已诚实丢弃相关字段，登记待后端补齐。
- **mock-session.ts 退场**：`proxy.ts` 仍依赖其 `SESSION_COOKIE_NAME` 做双轨门禁判断，需等全仓路由迁移完（远超本次 4 分支范围）才能整体删除该 mock 层；届时也应一并清理 `mock-session.ts` 顶部提及已删文件的过时注释。
