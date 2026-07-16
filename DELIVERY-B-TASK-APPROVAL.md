# DELIVERY — B-APPROVAL（#1）+ B-TASK-BFF（#19-20）+ G45 Suspense 修复

worktree: `E:\Agent program\CMC_ERP\mediahub\wt\wireB-task`
branch: `feature/wireB-task-approval`
基线/HEAD: `dev=e2494f4`（本卡未新增 commit 前 HEAD 与基线相同，改动见下方 commit）
merge-base dev HEAD: `e2494f4`（未偏离）

---

## 1. 任务范围回顾

1. `api/approvals/route.ts`（#1，B-APPROVAL）：接 `GET /approvals` 聚合，参照 mock `listPendingApprovals()` 现逻辑切真。
2. `api/tasks/batch-dispatch/route.ts`（#19，B-TASK-BFF）：token 校验部分切真。
3. `api/tasks/batch-token/route.ts`（#20）：token 生成/校验切真。
4. 修 G45：`tasks/batch/[action]/page.tsx` 的 `useSearchParams()` 未包 Suspense。
5. 只用 `mock-task-service.ts` 的 `listPendingApprovals`/`validateBatchToken`/`consumeBatchToken`，不碰其它函数，不删该文件。

---

## 2. 三个 route 的最终状态

### 2.1 `api/approvals/route.ts` — **已切真，完整**

真实后端无聚合端点（`ApprovalController_listBySubject` 只接受单一 `subjectType`+`subjectId` 查询，`approval.controller.ts` 头部注释明确写死"不发明后端未提供的聚合端点"）。BFF 层复刻 mock 版聚合逻辑：

1. `GET /tasks?status=pending_review` 取待审队列（原样转发，真实端点已存在）。
2. 对每条任务并行调 `GET /approvals?subjectType=task_delivery_review&subjectId=X` 与 `GET /approvals?subjectType=creative_video_dual_review&subjectId=X`。
3. 纯函数 `computeApprovalItem()`（已抽出、已单测、已 mutation 自证）计算 `isDualReview`/`deptApproved`/`instructorApproved`，判据与 `task.service.ts` `reviewTask()` 的 `final_by_department_head`/`final_by_instructor_or_chair_deputy` 判据完全一致。

**已知缺口（登记，非本卡可修）**：`isDualReview` 在 mock 层来自 `TaskType.deliveryReviewMode`，真实后端**没有任何端点暴露 `TaskType` 详情**（`task.controller.ts` 14 个端点逐一核对、`toTaskView`/`toTaskListItemView` 均只返回 `taskTypeId` 外键、openapi.json 无 `task-types` 路径）。降级策略：若该任务在 `creative_video_dual_review` 主题下已有 ≥1 条审批记录，判定 `isDualReview=true`（真实数据强信号）；若两个主题下都还没有任何记录（任务刚进 `pending_review`，无人审批过），保守判定 `isDualReview=false`（不显示双审进度条，只影响展示文案，不影响 `reviewTask()` 本身的权威判断）。**建议归属**：新增 `GET /task-types` 或在 `toTaskView` 里带出 `taskType.deliveryReviewMode`（更小改动）。

`GET /approvals` 真实端点挂 `@VisibilityScope("DH+")`，非 DH+ 调用者会在聚合请求中收到 403（`RealApiError` 经 `Promise.all` 冒泡到外层 catch），行为符合预期（审批看板本就应只对 DH+ 可见），未绕过真实 VisibilityGuard。

`mock-session` 依赖已移除（原路由用 `readMockSession()` 做未登录 401 判断，现由 `fetchRealApi` 内部处理：无 `mh_real_jwt` → 抛 `RealApiError(401)`，行为与既有真实路由模式一致）。

### 2.2 `api/tasks/batch-dispatch/route.ts`（#19）— **部分切真，token 校验被阻塞（登记缺口）**

派发本身（`POST /tasks/:id/dispatch` 转发）**早已是真实调用**，本轮未改动这部分。本轮改动范围是 token 校验/消费。

**核实结果与任务书假设不符**：任务书写"后端 token 存储 K-3/T14 应已有真实端点，核实 openapi"——逐项核实后确认**没有**：

1. `apps/api/src/modules/task/task-batch-token.store.ts`（`TaskBatchTokenStore`）确实是真实 Redis 一次性令牌存储（G29/C-2 交付），`issueToken`/`peekToken`/`consumeToken` 三方法齐全，`task.module.ts` 已完整装配并 `exports`。
2. 但该文件头部注释明确写死："本次只交付 task 模块内可独立测试的存储服务类，**不新增 HTTP controller/DTO/端点契约**"。`task.controller.ts` 14 个路由逐一核对 + `apps/api/openapi.json` 全文 grep `batch-token|batch-dispatch|task-batch` **零命中**，没有任何 REST 端点包装这个存储类。
3. 更关键：token 的"生产者"`bot/orchestrator/orchestrator.service.ts` 的 `generateOneTimeToken()`（被 `resolveBatchOrDeepLink()` 调用）目前是裸字符串拼接（`Date.now().toString(36)+Math.random()...`），**完全没有调用** `TaskBatchTokenStore.issueToken()`——即便 admin-console 这层去调真实 store 的假想端点，store 里也永远不会有 bot 真实签发的 token，生产链路整条未接通。
4. `docs/14-公测前修缮总计划.md` §4 台账 **G29 本就是 🟡 未解状态**（"admin batch-dispatch 深链 token 簿记仍是前端内存……需后端 token store 或确认 bot 已有等价端点""待派（波C）"），与任务书前提"应已有真实端点"矛盾。

本卡范围明确禁止"碰后端/bot 模块"，故无法就地补齐这个缺口。**处置**：`validateBatchToken`/`consumeBatchToken` 保留读 `mock-task-service.ts`（诚实反映当前状态，未假装接了不存在的端点——伪造契约合规比不接线更危险），在两处 route.ts 头部写清全部证据链，等价于书面 STOP + 登记，供 leader 派发补齐后端端点的后续卡。

### 2.3 `api/tasks/batch-token/route.ts`（#20）— **同 #19 阻塞原因，保留 mock**

原因与 2.2 完全一致（同一个后端缺口），route.ts 头部注释指向 batch-dispatch 的详细证据，不重复贴。

---

## 3. G45 Suspense 缺陷修复 — **已修复**

`apps/admin-console/src/app/(dashboard)/tasks/batch/[action]/page.tsx`：原 `useSearchParams()` 在 `"use client"` 组件顶层直接调用，无 `<Suspense>` 边界，Next16 静态预渲染阶段会 `exit 1`。

修法（标准 Next16 修法，与 B-AUTH 报告里描述的模式一致）：把依赖 `useSearchParams()`/`useParams()` 的全部逻辑抽成内部组件 `BatchActionPageInner`，`export default` 的 `BatchActionPage` 只负责 `<Suspense fallback={...}><BatchActionPageInner /></Suspense>`。fallback 文案沿用原 loading 态"校验链接中…"，不产生视觉跳变。

验证：`pnpm --filter admin-console build` 后 `/tasks/batch/[action]` 路由从此前的隐患点变为正常 `ƒ`（动态渲染）标注，未抛错；同一次 build 里 `/recruitment/applications/batch`（B-RECRUIT 的同类页面）也一并通过，说明本分支当前 build 无残留 G45 阻塞。

---

## 4. 验证结果

### 4.1 build（`pnpm --filter admin-console build`）—— **exit 0**

62 页面全部生成成功，含 `/api/approvals`、`/api/tasks/batch-dispatch`、`/api/tasks/batch-token`、`/tasks/batch/[action]`、`/recruitment/applications/batch`。未出现 recruitment 页导致的 exit1（任务书预警的"若 recruitment 页导致你的 build 仍 exit1 属预期"情况**未发生**——本分支上 recruitment/applications/batch 页已能正常预渲染，无需特殊说明区分）。

### 4.2 lint（`pnpm --filter admin-console lint`）—— **exit 0**

`eslint .` 零警告零错误。

### 4.3 单元/契约测试（`apps/admin-console` jest，8 suites）—— **25/25 通过，0 fail 0 skip**

- `approvals/route.contract.spec.ts`：10 tests（4 条原有 shape 校验 + 6 条新增 `computeApprovalItem()` 聚合逻辑单测：单审通过/未审、双审从 dual 记录推断/仅 pending/双方都过、防止 delivery 记录误混入 dual 判定）。
- `batch-dispatch/route.contract.spec.ts`：4 tests（含一次性 token 消费后重放失效校验，覆盖 token 校验语义，B-TASK-BFF 不需 Playwright 的这部分契约测试已覆盖）。
- 其余 6 个既有 suite（equipment-approvals 等）无回归，全部通过。

**Mutation 自证**（docs/15 §2 第④步）：把 `computeApprovalItem()` 核心逻辑 `isDualReview = dualRecords.length > 0` 掏空为 `isDualReview = false` → 4 条相关测试立即变红（预期失败，输出见会话记录）→ 还原后 10/10 变绿。证明新增测试不是空壳。

同时发现并顺手补强了一个**既有测试盲区**（非本次改动引入，`route.contract.spec.ts` 原有 4 条测试 fixture 只用 `deptApproved: true`，从未覆盖 `false` 分支，最初尝试 mutation `assertApprovalBoard` 内 `deptApproved` 字段验证时未被抓到）——已通过新增 `computeApprovalItem` 测试组覆盖 `deptApproved: false` 场景，不改动原有 `assertApprovalBoard` 测试范围。

### 4.4 Playwright 真机联调 — **未做，按任务书要求标注待办**

- approvals（#1）：任务书要求"需 Playwright 真机联调"。本次会话未配 Playwright/真实 apps/api 联调环境，**未做真机验证**，待办登记见 §5。
- batch-dispatch/batch-token（#19-20）：任务书"B-TASK-BFF 不需 Playwright"，契约测试已覆盖 token 校验语义（§4.3），此项达标。

---

## 5. 缺口登记（供 leader 汇入 docs/14 §4 台账）

| 编号建议 | 严重度 | 内容 | 归属 | 证据 |
|---|---|---|---|---|
| （关联 G29） | 🟡 | admin-console `batch-dispatch`/`batch-token` 的 token 校验/消费**仍是 mock 内存簿记**，无法切真——`TaskBatchTokenStore` 只有服务类无 HTTP 端点，且 bot orchestrator 未调用 `issueToken()` 写入。任务书原前提（"应已有真实端点"）已核实不成立。**建议**：新卡补 (a) task 模块新增 batch-token HTTP 端点包装 `TaskBatchTokenStore`；(b) `orchestrator.service.ts` `generateOneTimeToken()` 改调 `issueToken()` 真实持久化。两者缺一都无法让本卡的 token 校验切真 | task/bot 后端 | 本报告 §2.2，`task-batch-token.store.ts` 头部注释，`orchestrator.service.ts:463` | 阻塞 #19/#20 全部切真，不阻塞本卡已完成部分 |
| 新 | 🟡 | `GET /approvals` 聚合视图缺 `isDualReview` 权威数据源——真实后端任何 task 端点都不返回 `TaskType.deliveryReviewMode`，前端只能用"该任务是否已有 `creative_video_dual_review` 审批记录"做启发式推断，任务刚进入待审、尚无人审批时无法判断，保守显示单审文案 | task 后端（`task.controller.ts`/`task-view.util.ts`） | 本报告 §2.1 | 不阻塞看板可用性，只影响双审进度条展示时机（推断窗口：首次有人审批之前） |

---

## 6. scope 核对（自检）

- 只改：`api/approvals/route.ts`、`api/tasks/batch-dispatch/route.ts`、`api/tasks/batch-token/route.ts`、`tasks/batch/[action]/page.tsx`、`api/approvals/route.contract.spec.ts`（新增 mutation 覆盖测试，与 route.ts 改动同文件对）。共 5 个文件，`git diff --stat` 已核对，无越界改动。
- `mock-task-service.ts` **未改动、未删除**（`git diff` 零输出确认）；只消费了本卡授权的三个函数（`listPendingApprovals` 已完全退出消费——见下条；`validateBatchToken`/`consumeBatchToken` 因 §2.2/§2.3 阻塞仍消费）。
- `listPendingApprovals` 现已 **零消费**（`grep` 确认仅剩注释引用），为后续"批次8 收尾"删除 `mock-task-service.ts` 铺路，但因 `validateBatchToken`/`consumeBatchToken` 仍需该文件，本卡不满足删除条件，未擅自删除。
- 未碰其它批次 route（`mock-recruitment-service.ts` 的同名 `validateBatchToken` 函数是完全独立的文件/独立函数，未触碰）；未碰后端 `apps/api/**`；未碰 `bot/orchestrator/**`；未碰 `layout.tsx`（B-AUTH owns）。
- `packages/dto/src/generated/schema.ts` 在 `pnpm --filter "@mediahub/*" build` 后出现纯 CRLF/LF 换行符噪音 diff（`git diff` 内容为空），已 `git checkout --` 还原，未纳入本次改动。

---

## 7. 交付 commit

见 `git log` 本分支最新一条 commit（本报告写入后由同一 agent 执行 `git commit`，commit message 见 git log，不在此重复贴）。报告本身不入 commit 追踪之外的任何形式主义收尾——本节仅记录事实。
