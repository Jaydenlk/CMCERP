# DELIVERY — 批次8：B-TASK-BFF（#19-20）token 真接线 + mock-task-service 退场

worktree: `E:\Agent program\CMC_ERP\mediahub\wt\batch8`
branch: `feature/batch8-task-token-fe`
基线: `dev=76f36a8`（已含 G48 `TaskBatchTokenStore` HTTP 端点 + bot 编排真签发）

---

## 1. 任务范围回顾

前序分支（`wt\wireB-task`，见历史 `DELIVERY-B-TASK-APPROVAL.md` §2.2/2.3）在 G48 未合并前，把 `tasks/batch-token`（#20）、`tasks/batch-dispatch`（#19）两个 route 的 token 校验/消费部分登记为"暂不能切真"，理由是：`TaskBatchTokenStore` 只有类没有 HTTP controller，且 bot 编排层的 `generateOneTimeToken()` 没有真调 `issueToken()`（生产链路整条未接通）。

本卡任务：G48 已合 dev，核实上述两个阻塞点均已解除后，把这两个 route 从本地 mock 簿记切到真实端点，并让 `mock-task-service.ts` 退场。

## 2. 前置核实（G48 是否真的补齐了链路）

逐项复核，非推测：

1. **HTTP 端点**：`apps/api/src/modules/task/task-batch-token.controller.ts` 新增 `TaskBatchTokenController`，`GET /tasks/batch-token`（`peekBatchToken`，只读不消费）+ `POST /tasks/batch-dispatch`（`batchDispatch`，消费 token 后逐条真调 `TaskService.dispatchTask()`）。`apps/api/openapi.json` 已收录两条路径 + `BatchTokenValidationDto`/`BatchDispatchRequestDto`/`BatchDispatchResultDto`/`BatchDispatchFailureItemDto` 四个 schema。锚定测试 `task-batch-token.controller.spec.ts`（10 条用例，覆盖 401/403/valid:false/一次性重放 409/越权 taskIds 400）已存在且描述真实断言。
2. **生产者（bot 编排）**：`apps/api/src/modules/bot/orchestrator/orchestrator.service.ts:484` 已把 `generateOneTimeToken()` 改为真调 `taskBatchTokenStore.issueToken({ action: "dispatch", taskIds: targetIds })`，不再是裸字符串拼接。
3. 结论：token 从"bot 签发→Redis 存储→HTTP 端点校验/消费"整条链路已经真实接通，前序卡的阻塞前提不再成立，可以切真。

## 3. 关键契约落差（真实端点 ≠ 旧 mock 形状，已处理）

真实 `GET /tasks/batch-token`（`BatchTokenValidationDto`）只返回 `{valid, taskIds, method?, inviteeMemberId?, role?}`——**不含任务详情对象**。旧 `mock-task-service.ts#validateBatchToken()` 会把 `taskIds` 一次性 hydrate 成 `tasks: MockTask[]` 塞进响应体，批量派发页表格（`tasks/batch/[action]/page.tsx`）直接消费这个 `tasks` 数组渲染任务编号/标题/状态列。

真实后端没有"按 taskIds 批量查任务详情"的聚合端点，因此本卡新增 `lib/real-task-batch-api-client.ts#fetchTasksByIds()`：拿到真实 `taskIds` 后并发调用既有真实 `GET /tasks/:id`（`apps/admin-console/src/app/api/tasks/[id]/route.ts` 同款 `fetchRealApi` 转发模式）逐条补齐，单条 404/403 静默丢弃（不拿假数据顶替，`missingTaskIds` 保留供未来需要时诊断），不发明后端不存在的批量详情端点。`route.ts` 组装完 `tasks` 后仍复用 `assertBatchDispatchToken()`（BFF 视图断言）校验最终响应形状，页面组件零改动即可继续渲染。

`lib/bff-contracts/batch-dispatch.ts` 因此拆成两层断言：
- `assertRealBatchTokenValidation()` / 隐式复用 `assertBatchDispatchResult()`：校验**后端原始契约**（对齐 `components["schemas"]["BatchTokenValidationDto"]`，来自 `@mediahub/dto` 生成物，非手写）。
- `assertBatchDispatchToken()`：校验 **BFF 编排后的视图**（含 hydrate 出来的 `tasks`），供页面消费。

`POST /tasks/batch-dispatch` 侧真实响应（`BatchDispatchResultDto`）与旧 mock 形状 `{dispatched, failed}` 完全一致，无需 hydrate，route.ts 简化为纯转发。

## 4. 两个 route 的最终状态

### 4.1 `api/tasks/batch-token/route.ts`（#20）— **已切真**

`GET /tasks/batch-token?token=` 转发真实端点 → `assertRealBatchTokenValidation()` 校验原始响应 → 若 `valid:true`，用 `fetchTasksByIds()` 并发 hydrate 任务详情 → `assertBatchDispatchToken()` 组装成页面消费形状返回。401/其它非 2xx 原样透传真实错误信封与状态码。

### 4.2 `api/tasks/batch-dispatch/route.ts`（#19）— **已切真**

真实 `POST /tasks/batch-dispatch` 一次调用内原子完成"消费 token → 校验 taskIds 子集 → 逐条 `dispatchTask()`"，route.ts 收窄为纯薄代理透传（同 `../[id]/route.ts` PATCH 一致的模式），不再有本地 token 校验/消费/派发循环。错误信封透传：token 失效/重放 → 真实 409 `STATE_TRANSITION_ILLEGAL`；taskIds 越出绑定集合 → 真实 400 `VALIDATION_FAILED`；未认证 → 401（`fetchRealApi` 统一处理）。

### 4.3 页面组件 `tasks/batch/[action]/page.tsx` — **1 处真实 bug 顺手修**

`handleSubmit()` 原来 `setResult(body.data)`——真实 `POST /tasks/batch-dispatch` 响应无 `data` 外层包裹（`BatchDispatchResultDto` 直接是 `{dispatched, failed}`，后端无全局 `TransformInterceptor`），改成 `setResult(body)`。表格渲染逻辑（`tasks`/`taskNo`/`title`/`status` 三列）与 BFF 视图字段名一致，零其它改动。

### 4.4 `mock-task-service.ts` — **已删除，零残留**

`grep -rn "from ['\"].*mock-task-service['\"]"` 全仓库确认删除前只有 3 个消费者（本卡范围内的 2 个 route + 1 个 contract spec），删除后 admin-console 全目录零 import 残留（仅两处不相关文件里的**历史 prose 注释**提及文件名，非导入，未改动，超出本卡范围）：
- `lib/mock-project-service.ts:3` 注释里提"同 mock-task-service.ts 既有约定"
- `api/tasks/route.ts:4` 注释里提"从调 mock-task-service 改为薄代理"

`lib/mock-task-data.ts`（纯数据文件，与 `mock-task-service.ts` 是两个不同文件）保留不动——仍被 `tasks/page.tsx`、`tasks/batch/[action]/page.tsx`、`mock-project-service.ts`、`bff-contracts/approvals.ts` 等多处消费，不在本卡删除范围。

### 4.5 契约测试 `route.contract.spec.ts` 重写

原测试依赖 `mock-task-service.ts` 的 `validateBatchToken`/`consumeBatchToken` 验证"一次性重放拒绝"语义——该语义现在由真实 `TaskBatchTokenStore`/`TaskBatchTokenController` 承担，并有独立锚定测试（`apps/api/src/modules/task/task-batch-token.controller.spec.ts`，10 条用例含 409 重放/400 越权），本文件不重复模拟后端行为。重写后 6 条测试收窄为纯"BFF 契约形状断言"：`assertBatchDispatchResult`/`assertBatchDispatchToken`/`assertRealBatchTokenValidation` 各自的正常值+异常值分支。

## 5. 新增文件

`lib/real-task-batch-api-client.ts`：`fetchTasksByIds(taskIds)` 并发拉真实任务详情，返回 `{tasks, missingTaskIds}`，单条失败不抛出、不编造占位数据。

## 6. 验证结果

```
GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\mediahub\\wt\\batch8","steps":[{"name":"lint(admin-console)","pass":true,"key":"exit=0"},{"name":"build(admin-console)","pass":true,"key":"exit=0"}]}
```

- `pnpm --filter admin-console test`：8 suites / 32 tests 全绿（含重写后的 6 条 batch-dispatch 契约测试）。
- `pnpm --filter "@mediahub/dto" build` 重跑确认 `packages/dto/src/generated/schema.ts` 相对当前 `apps/api/openapi.json` 零 diff（K-2 生成物不变式已满足，未提交该文件）。
- `grep -rn "from ['\"].*mock-task-service['\"]"` admin-console 全目录零命中。

## 7. 联调待办（诚实登记，未伪造）

**Playwright 桌面/移动真机走查未做**——原因：批量派发深链页需要真实 apps/api + Postgres + Redis + 一个真实登录 JWT（`mh_real_jwt` cookie）+ 一个真实 bot 签发的 batch-token（`Task` 表里存在的真实 taskIds）才能走通"打开深链→表格渲染真实任务→提交派发→查看结果"完整流程。本次会话检查到的可用 docker 基础设施（`mediahub-postgres-1`/`mediahub-redis-1`）是跨 worktree 共享资源，且当前唯一运行中的应用容器栈（`t44-*`）是另一个任务的旧镜像快照、不含本卡改动，贸然探测/复用有干扰其它并行 agent 的风险，故未擅自动用。

待办范围（供下一步联调 agent 或人工执行）：
1. 起本 worktree 的真实 `apps/api`（连一个专用/隔离的 Postgres+Redis，不复用共享容器），跑迁移，seed 至少 2 条 `pending_dispatch` 状态任务 + 1 个部长/PL 角色成员。
2. 通过 bot 编排真实调用（或直接调 `TaskBatchTokenStore.issueToken()`）签发一个绑定这 2 条任务的 batch-token。
3. Playwright 打开 `/tasks/batch/dispatch?token=<真实token>`，桌面 1280+ 与移动 375×812 各走一遍：正常流程（表格渲染真实任务编号/标题/状态→勾选→指派→提交→查看 dispatched/failed 结果）+ 边界场景（失效/伪造 token → "链接已失效"文案；重放已消费 token → 409 拦截）。
4. `browser_console_messages` 确认零新增 error/warning。

未做此步不影响本卡已完成部分的可信度：契约层（BFF 断言函数 + 真实后端 controller spec）已用真实 DTO 形状交叉验证，两个 route 的转发逻辑与错误信封透传经代码走查 + build/lint/test 三重门禁确认，缺的只是"浏览器里点一遍"这最后一层，如实标注不冒充已做。

## 8. Git

单个 commit，改动范围：
- `apps/admin-console/src/app/api/tasks/batch-token/route.ts`（切真）
- `apps/admin-console/src/app/api/tasks/batch-dispatch/route.ts`（切真）
- `apps/admin-console/src/app/api/tasks/batch-dispatch/route.contract.spec.ts`（重写）
- `apps/admin-console/src/app/(dashboard)/tasks/batch/[action]/page.tsx`（修 `body.data` 解包 bug + 注释更新）
- `apps/admin-console/src/lib/bff-contracts/batch-dispatch.ts`（新增后端原始契约断言）
- `apps/admin-console/src/lib/real-task-batch-api-client.ts`（新增）
- `apps/admin-console/src/lib/mock-task-service.ts`（删除）

未触碰其它批次/后端/其它 app。
