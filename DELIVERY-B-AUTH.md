# DELIVERY-B-AUTH — 波B / B-AUTH 批次交付报告

日期：2026-07-16 | 分支：`feature/wireB-auth` | 基线：`dev=e2494f4` | 执行者：前端接线 agent（本次会话）

范围：docs/23 §1 route 清单 #2-7，admin-console 认证相关 6 个 route.ts 从 mock 切真后端；配套改 `(dashboard)/layout.tsx`、`home/page.tsx` 的会话读取路径；`real-session.ts` 新增 Server Component 用的真实会话读取工具。

---

## 0. 改动前三问（docs/15 §2）

1. **哪类问题**：A=契约漂移。mock 层（`mock-auth-service.ts`/`mock-session.ts`/`mock-role.ts`）与真实 `apps/api/src/modules/auth/*` 早期已按同一契约设计（`mock-auth-service.ts` 头注释自述"契约结构逐一对齐"），但两点漂移在真接线时暴露：①真实 `GET /auth/me` 响应无 mock 独有的 `roleLabel` 派生字段；②真实 `invite-code/register` 的 DTO 校验失败走 Nest 默认异常形状而非本仓 `{error:{code,message}}` 包络。均按 §8 决策树处理，见下文各 route 小节。
2. **同模式全仓还有几处**：grep `readMockSession|mock-session` 全仓 21 处命中（`proxy.ts` + 15 route.ts + 2 页面 + mock 内部文件本身），本批次只改其中 3 处消费方（`auth/me/route.ts` 改为真实转发、`layout.tsx`、`home/page.tsx`），其余 12 处 route.ts 属其它批次（B-RECRUIT/B-PROJECT/B-APPROVAL），不动；`proxy.ts` 双轨门禁本身不改（已稳定见 docs/23 §3）。
3. **修复会破坏谁**：`mock-session.ts`/`mock-role.ts` 不删除、不改内部实现，仍有 12 处其它路由消费方原样可用；`real-session.ts` 只做新增函数（`readRealCurrentUser`/`realRoleLabelOf`），未改任何已有导出签名，`equipment/*`、`dashboard/*`、`tasks/*` 等 20+ 个已迁移路由的既有调用不受影响（已用 `tsc --noEmit` 全量复查，见 §3）。

---

## 1. 六个 route 逐个状态

### #2 `GET /api/auth/feishu/authorize-url` → 真 `GET /auth/feishu/authorize-url`
- **权限**：`PUBLIC`（真实 `AuthController` 标注 `@VisibilityScope("PUBLIC")`，无 `JwtAuthGuard`）。
- **改动**：`app/api/auth/feishu/authorize-url/route.ts` 改为直连 `apiInternalBaseUrl()` 拼接真实路径，纯转发 `redirect` query 与响应体/状态码。**不走** `real-session.ts` 的 `fetchRealApi`（该封装无 token 时抛 401——但本端点是登录前入口，未登录调用是正常路径，用 401 拦截是错误判断）。
- **响应 shape 变化**：真实成功响应 `{url: string}`，`url` 现在是真实飞书授权域名（依赖 `FEISHU_APP_ID` 配置，见 §4 真机联调待办）；此前 mock 版返回站内路径 `/login/feishu-mock?...`。前端登录页 `handleFeishuLogin()` 只做 `window.location.href = data.url`，不关心 url 具体值，无需改动。
- **错误 shape**：真实 `validationFailed()` 走 `{error:{code,message}}` 包络（`http-error.util.ts`），与 mock 版一致，登录页错误处理逻辑不变。

### #3 `GET /api/auth/feishu/callback` → 真 `GET /auth/feishu/callback`
- **权限**：`PUBLIC`。
- **改动**：同上直连转发。成功分支（`{token, member}`）改写 `mh_real_jwt`（`REAL_SESSION_COOKIE_NAME`）而非 mock 的 `mh_token`，与 `dev-login` route 既有模式统一（单轨，不再双写两个 cookie）。`needsRegistration` 分支不设 cookie，原样透传。
- **响应 shape 变化**：真实 `member` 字段集合远大于 mock 版 `PublicMemberView`（含 `studentId`/`grade`/`phone`/`email`/`createdAt`/`updatedAt` 等），回调页面 `callback/page.tsx` 只读 `token`/`needsRegistration`/`error`，不解析 `member` 字段，无需改动。

### #4 `POST /api/auth/invite-code/register` → 真 `POST /auth/invite-code/register`
- **权限**：`PUBLIC`。
- **改动**：直连转发，删除了原 route.ts 内重复实现的一份字段级必填/密码长度/组别枚举校验（该校验对齐的是 mock DTO，真实后端已用 `class-validator` + 控制器级 `ValidationPipe` 做同等校验）。成功时设 `mh_real_jwt` cookie。
- **【已登记缺口】校验错误 shape 不一致**：真实 `RegisterInviteCodeDto` 校验失败（如密码<8位、部门枚举非法）不经 `http-error.util.ts`，走 Nest `ValidationPipe` 默认异常形状 `{statusCode,message,error}`，而非本仓统一的 `{error:{code,message}}`。登录页 `registerData.error?.message` 在此形状下取不到值，会退化显示通用文案"系统开小差了…"而非具体字段错误——**不是崩溃**（已有 `?.` 可选链兜底），但用户体验上损失了具体错误提示。根因是 `auth` 模块未接全局 Exception Filter 统一两种错误来源；不在本卡范围内修（后端问题，涉及新增全局机制），登记为后端缺口。真实用户走正常路径不会触发（登录页 `runClientValidation()` 已在客户端拦掉全部必填/长度校验，只有绕过前端直接打 API 才会撞到这个形状差异）。
- **响应 shape 变化**：同回调，`member` 字段更完整，页面不解析该字段，无影响。

### #5 `POST /api/auth/invite-code/validate` → 真 `POST /auth/invite-code/validate`
- **权限**：`PUBLIC`。
- **改动**：直连转发，无 shape 差异（`{valid,codeType,remainingUses,message}` 字段名与 mock 版完全一致，`auth.service.ts` 头部注释本就自述与 mock 逐一对齐）。

### #6 `POST /api/auth/logout` → 真 `POST /auth/logout`
- **权限**：`SELF`（真实端点挂 `JwtAuthGuard`，需要 Bearer token——与 mock 版"无条件删 cookie"不同，真实版必须携带有效 JWT 才能触发黑名单写入）。
- **改动**：改用 `fetchRealApi("/auth/logout", {method:"POST"})`（与其它已迁移 SELF 端点同一模式），成功/失败都清除 `mh_real_jwt` cookie。未登录（无 token）调用时 `fetchRealApi` 抛 `RealApiError(401)`，本路由捕获后**仍返回 200 `{success:true}`**（幂等语义：未登录调登出 = 已经是登出状态，不报错阻断，与 mock 版无条件成功的观感一致）。
- **语义增强**：真实 `AuthService#logout` 把 token 的 `jti` 拉黑（Redis TTL 到期），比 mock 版单纯删 cookie 更强——旧 token 即使被重放也会被服务端拒绝。

### #7 `GET /api/auth/me` → 真 `GET /auth/me`
- **权限**：`SELF`（`JwtAuthGuard`）。
- **改动**：改用 `fetchRealApi("/auth/me")`，同 equipment 试点模式直连转发。
- **【已登记决策，非缺口】`roleLabel` 字段消失**：真实响应 `{member: PublicMemberView, roles: RoleCode[]}` 不含 mock 版独有的 `roleLabel`（mock 层的展示派生字段，真实后端只给数据不给文案，符合契约分工）。**不在此处伪造该字段**（docs/15 §8 决策树第1条"mock 臆造→删掉前端对它依赖"）。当前 admin-console 无任何客户端代码消费 `/api/auth/me` 的 JSON（grep 全仓确认 0 命中），唯二两个消费方 `layout.tsx`/`home/page.tsx` 本轮已改为直接调 `real-session.ts#readRealCurrentUser()`（Server Component 内部调用，不经这层 route.ts）+ `realRoleLabelOf()` 自行派生文案，不依赖这个字段。

---

## 2. 配套改动（非 route.ts，任务要求内）

### `apps/admin-console/src/lib/real-session.ts`（新增，未改已有导出）
新增 `RealCurrentUser` 类型、`readRealCurrentUser()`（Server Component 用，内部走 `fetchRealApi("/auth/me")`，401/网络错误统一返回 `null`）、`realRoleLabelOf()`（与 `mock-session.ts#roleLabelOf` 同一份文案表，供真实路径复用）。

### `apps/admin-console/src/app/(dashboard)/layout.tsx`
`readMockSession()+roleLabelOf` → `readRealCurrentUser()+realRoleLabelOf`。修复的真实问题：`proxy.ts` 双轨门禁下，只持有 `mh_real_jwt`（无 `mh_token`）的真实登录用户此前能通过中间件，但 layout 仍读 mock cookie 拿不到 session，显示"未登录成员"假占位——这是双轨鉴权解耦后遗留的真实 bug，本次一并修正（在本卡范围内，改动点就是任务指定的这两个文件）。

### `apps/admin-console/src/app/(dashboard)/home/page.tsx`
同上语义改动，`session.name`/`session.baseRole`/`session.department` → `user.member.name`/`user.member.baseRole`/`user.member.department`（真实 `PublicMemberView` 同名字段，`department` 值域一致，无 shape 差异）。

### 未改动（任务明确要求保留）
`mock-session.ts`、`mock-role.ts` 原样保留，未删任何导出、未改内部实现——仍有 12 处其它批次 route.ts 消费。`mock-auth-service.ts`/`mock-auth-data.ts` 本轮改动后已无任何 route.ts 引用（grep 全仓 0 命中），**未删除**（范围铁律：只改 6 个 route.ts，退场是独立收尾步骤）。

---

## 3. Headless 验证结果（lint + build + tsc）

```
node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --frontend admin-console
```

- `lint(admin-console)`：**exit=0**（0 error 0 warning）。
- `build(admin-console)`：**exit=1** —— 但失败原因与本卡改动**无关**，见下方"发现的阻塞性缺口"。

补充验证（隔离本卡改动的正确性，绕开下方阻塞性缺口）：
```
pnpm --filter admin-console exec tsc --noEmit -p tsconfig.json
```
结果：**0 错误**，全量 admin-console（含本卡改动的 9 个文件 + 其余全部既有文件）类型检查干净通过。`next build` 在本卡改动之外的文件失败前，已完成 "Compiled successfully" + "Finished TypeScript"（Turbopack 编译与 tsc 均通过），失败点在后续的静态页面预渲染阶段，与编译/类型层无关。

前置环境步骤（docs/07 附录 + docs/15 §3 已知坑，本次执行记录）：`corepack` 已在 PATH；`pnpm install --no-frozen-lockfile`（`CI=true`）确认已是最新；`pnpm --filter "@mediahub/*" build` 补建 7 个 workspace 包的 `dist`（此前未构建，`@mediahub/ui-desktop` 等 module-not-found 的根因，非本卡引入）。

### 发现的阻塞性缺口（登记，未修，非本卡范围）

`pnpm --filter admin-console build` 在静态导出阶段于 `/recruitment/applications/batch` 页失败：

```
⨯ useSearchParams() should be wrapped in a suspense boundary at page "/recruitment/applications/batch".
Error occurred prerendering page "/recruitment/applications/batch".
```

- **根因**：`app/(dashboard)/recruitment/applications/batch/page.tsx`（T41 交付物，commit `d14ea57`，B-RECRUIT 批次文件）在 `"use client"` 组件顶层直接调 `useSearchParams()`，未包 `<Suspense>` 边界——Next.js 16 对此类"CSR bailout"场景强制要求 Suspense 包裹，否则静态预渲染直接报错退出整个 build。
- **确认为基线预存缺陷、非本次改动引入**：①该文件本次会话未触碰（`git status` 确认）；②`git log` 显示最后改动于 `d14ea57`（T41 commit，早于本卡）；③兄弟 worktree `wt/wireB-mobile`、`wt/wireB-project` 与本 worktree 同一基线 `e2494f4`，同样会撞到这个文件；④同 worktree 内 `app/(dashboard)/tasks/batch/[action]/page.tsx`（T14 交付物）有完全相同的 `useSearchParams()` 无 Suspense 包裹模式，大概率是 build 继续跑下去会撞到的第二个同类失败点（Next.js 遇首个预渲染错误即终止 build，未验证到这一个）。
- **影响范围**：整个 admin-console 的 `next build`（生产构建/Docker 镜像打包）当前无法产出，不只影响 B-AUTH，是全局阻塞项。
- **严重度**：高（阻塞生产部署），**建议归属**：B-RECRUIT 批次（该文件的原始责任批次）或专设一张"Next 16 Suspense 边界批量核查"卡（因为至少命中 2 处同构文件，可能不止这些，需要全仓 grep `useSearchParams` 逐一核查是否都包了 Suspense）。
- **未修复原因**：明确超出 B-AUTH 范围（`recruitment/applications/batch/page.tsx` 非本卡指定的 6 个 route.ts 之一，也非 `layout.tsx`/`home/page.tsx`），按 docs/15 §1 铁律6"scope 手术刀"与 §10.11"卡外发现只登记不顺手修"处理，未擅自修复即使修复本身是机械性一行改动。

---

## 4. 真机联调待办清单（Playwright 当前 MCP 不可用，未做真机验证，如实标注）

以下按任务要求列出，供后续 Playwright 恢复后串行执行（docs/15 §2 全局串行约束）：

1. **前置条件**：需先解决 §3 登记的 build 阻塞缺口（或临时用 `next dev` 跑真机验证，不依赖 `next build` 产物）；需真实 `apps/api` 启动（PG/Redis/JWT_SECRET 等环境变量到位，见 docs/15 §5）；`AUTH_MODE=jwt-passthrough`（当前无真实 `FEISHU_APP_ID`/`FEISHU_APP_SECRET`，飞书官方 OAuth 走不通，用 `POST /auth/dev-login` 签真 JWT 替代，`app/api/auth/dev-login/route.ts` 已就绪不属本卡改动）。
2. **飞书授权 URL 场景**：真机点击"使用飞书账号登录"，验证 `/api/auth/feishu/authorize-url` 返回真实飞书域名 URL（若 `FEISHU_APP_ID` 未配置，验证是否优雅报错而非崩溃——`buildFeishuAuthorizeUrl` 依赖 `FeishuOAuthStrategy`，未配置凭证时的行为需真机确认）。
3. **飞书回调场景**：真机验证 `needsRegistration` 分支（未绑定飞书账号）与成功登录分支（`mh_real_jwt` cookie 正确写入、`document.cookie` 不可读到该 httpOnly cookie、跳转到 `redirect` 参数指定页面）。
4. **邀请码注册场景**：正常注册（真实 DB 写入 `Member` + `InviteCodeUsageRecord`，事务性并发防重放——`auth.service.ts` 已有原子 UPDATE 锁，真机验证同一 `single_use` 码并发提交两次仅一个成功）；边界场景（已用完/过期/撤销的邀请码提示文案是否正确路由到具体字段错误 vs 通用错误，验证 §1 #4 登记的 shape 差异实际影响面）。
5. **登出场景**：登录后登出，验证 `mh_real_jwt` cookie 被清除、旧 token 重放（如用 curl 带旧 Bearer 请求受保护端点）确实被拒绝（黑名单生效）。
6. **`auth/me` + 角色展示场景**：至少 2 个真实角色（`staff`/`department_head`，若能配置 `+SA` 叠加角色更好）分别登录，验证 `(dashboard)/layout.tsx` 顶栏与 `home/page.tsx` 首页展示的成员名/角色文案/组别正确对应数据库真实记录，非空白非恒定 mock 值。
7. **双轨鉴权回归**：验证 `proxy.ts` 未被破坏——同时测试"只有 `mh_token`（mock 用户，走其它未迁移 mock 路由）"与"只有 `mh_real_jwt`（本卡真实用户）"两种 cookie 组合仍都能通过中间件，互不干扰。
8. **移动视口**：admin-console 无强制移动端要求，但登录页/回调页需至少过一次 375×812 视口走查（响应式布局未变动，风险低，仍需留痕）。

---

## 5. 范围核对（自检）

- 只改了 6 个 route.ts + `real-session.ts`（新增函数，未改已有签名）+ `layout.tsx`/`home/page.tsx`（任务明确要求）；未新建 `real-auth-api-client.ts`（PUBLIC 端点用直连 fetch 已够用，SELF 端点复用既有 `fetchRealApi`，无需额外抽象层）。
- 未删除 `mock-session.ts`/`mock-role.ts`/`mock-auth-service.ts`/`mock-auth-data.ts` 任何文件。
- 未碰其它批次 route（`approvals`/`invite-codes`/`projects`/`recruitment`/`tasks/batch-*` 等一律未动）。
- 未碰后端 `apps/api`、未碰 mobile-portal/landing。
- `packages/dto/src/generated/schema.ts` 因 `pnpm --filter "@mediahub/*" build` 重新生成一次但内容字节级无变化（`git diff` 空），未纳入本次 commit。
