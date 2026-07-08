# FIN6 交付报告 — approval 收尾（T13↔T34 对接 + MT-T13a）

分支：`task/fin6`（worktree `E:\Agent program\CMC_ERP\wt\fin6`），基于 `dev@9b20953`。

## 任务A：T13↔T34 对接（消除 `[待T34补充]`）

### 侦察结论
`grep -rn "待T34补充" apps/api/src`（改动前）命中 3 处：
- `apps/api/src/modules/approval/approval-escalation.event.ts`（头部注释，授权标注）
- `apps/api/src/modules/approval/approval.spec.ts`（用例标题）
- `apps/api/src/modules/notification/escalation/escalation.service.ts`（T34 交付说明，反向引用同一标记）

通读两侧代码确认 seam 设计：T34 的 `EscalationService.checkAndEscalate()`（`apps/api/src/modules/notification/escalation/escalation.service.ts`）是刻意为 T13 预留的通用原语——判据不依赖 `ApprovalRecord`（用 `sourceTaskId: LINK → Task` + 调用方传入的 `referenceAt`/`escalatedToMemberId`），幂等（按 `(sourceTaskId, sourceType)` 去重），文件头注释明确写"T13 落地并合并后……只需调用本文件已导出的 `checkAndEscalate()` 通用原语即可完成真正的收口对接，无需改动本文件"。这与《00-总纲》T34 行登记的备注一致。

### 改了什么
1. **`ApprovalModule`**（`apps/api/src/modules/approval/approval.module.ts`）：新增 `imports: [..., NotificationModule]`。`NotificationModule` 导出 `[NotificationService, EscalationService]`，无反向依赖（`notification/` 不导入 `approval/`），不构成循环。
2. **`ApprovalService`**（`apps/api/src/modules/approval/approval.service.ts`）：构造函数注入 `EscalationService`。`scanOverdueCreativeVideoReviews()` 对每条真正超时（≥48h）且双审未齐全的候选，在返回可断言的 `ApprovalEscalationEvent` 之外，额外调用 `escalationService.checkAndEscalate({ sourceType: "creative_video_dual_review_timeout", sourceTaskId, referenceAt: enteredPendingReviewAt, escalatedToMemberId, now })`，真实写入 `EscalationRecord` 并经 `NotificationService.notify()` 派发通知。候选参数新增必填字段 `escalatedToMemberId`（调用方提供，同 `EscalationService.scanCreativeVideoDualReviewTimeouts()` 既有职责边界一致——"谁是主席"的组织架构解析不下沉到 approval/notification 服务层）。
3. **`ApprovalEscalationEvent`**（`approval-escalation.event.ts`）：`ApprovalEscalationEvent` 领域事件类本身保留（继续承载"本次扫描产出了哪些升级事实"这一内存返回值，供调用方/测试断言 `taskId`/`missingReviewRounds`/`hoursOverdue`），与已落库的 `EscalationRecord` 是同一升级事实的两种表示，不是重复真相源。
4. 消除全部 3 处 `[待T34补充]` 字面标记，改写为对接完成说明（含在 `escalation.service.ts` 追加"fin6 对接已完成"小节，保留原 T34 历史交付记录不删除，只是不再包含该字面标记本身）。

### 锚定测试（真实断言，非仅日志）
- `approval.spec.ts`"48 小时超时升级"用例：新增 `EscalationRecord` 落库断言（`sourceTaskId`/`sourceType`/`escalatedToMemberId`/`thresholdHours` 核对），且验证未超时/已齐全的另外两条候选均不落库。
- `task.spec.ts` 同名用例：经真实 HTTP `/tasks/:id/review` 流程 + `scanOverdueCreativeVideoReviews()`，断言 `EscalationRecord` 真实写入，并验证幂等（重复扫描同一超时任务不重复生成记录）。
- 两个 spec 的 fake db（`fake-approval-db.ts`/`fake-task-db.ts`）补齐了 `EscalationService`/`NotificationService` 完整依赖面的 fake repo（`Task`/`TaskType`/`ImAccountBinding`/`NotificationRule`/`NotificationRecord`/`EscalationRecord`），非 mock 掉 `EscalationService` 本身。

## 任务B：MT-T13a（since 窗口边界测试）

新增 1 条锚定测试于 `task.spec.ts`（`POST /tasks/:id/review` 组，紧邻 Task A 用例之后）：

场景：创意视频双审任务，第一轮仅部长通过（`final_by_department_head`，approved）、指导老师要求返工（`rework_required` → `Task.status='reworking'`）；返工重新提交（`submit-for-review`）后进入第二轮 `pending_review`（新的 `TaskStateLog`，`getCurrentReviewCycleStartAt()` 计算出的 `since` 前移）；第二轮仅指导老师重新审批通过，部长未在本轮重新审批。

断言分两层：
1. **端到端 HTTP 层**：第二轮指导老师审批通过后，响应体 `task.status` 仍为 `pending_review`（未被第一轮陈旧的部长 approved 记录误判为双审齐全而错误推进为 `completed`——这正是红线所在）。
2. **独立对照复核**（直接调用 `ApprovalService.evaluateCreativeVideoDualReviewCompletion()`）：以第二轮真实 cycleStart（从 `TaskStateLog` 复算，与 `getCurrentReviewCycleStartAt()` 同一口径）为 `since` 时，双审判定为未齐全（`false`）；不传 `since`（退化为全量历史查询）时，同一批数据被误判为齐全（`true`）。这一正反对照证明"since 收窄"这一行为本身确实改变了判定结果，不是"两轮恰好都不齐全"的巧合掩盖了潜在 bug。

## GATES_RESULT_JSON

```
GATES_RESULT_JSON:{"pass":true,"root":"E:\\Agent program\\CMC_ERP\\wt\\fin6","steps":[{"name":"lint(api)","pass":true,"key":"exit=0"},{"name":"tsc --noEmit","pass":true,"key":"exit=0"},{"name":"锚定 modules/approval/approval\\.spec\\.ts$ (≥9)","pass":true,"key":"Tests:       9 passed, 9 total"},{"name":"锚定 modules/notification/notification\\.spec\\.ts$ (≥22)","pass":true,"key":"Tests:       22 passed, 22 total"},{"name":"全量回归(≥267)","pass":true,"key":"Tests:       268 passed, 268 total"},{"name":"残留扫描 \"待T34补充\"","pass":true,"key":"0 命中"}]}
```

（268 = 267 基线 + 1 条新增 MT-T13a 边界测试；approval/notification 锚定数与基线持平，未被拆分/删减。）

## 残留扫描证据

```
$ grep -rn "待T34补充" apps/api/src
（无输出，0 命中）
```

## 真实 boot（§2.6）

1. `.env` 从 mediahub 根拷入 worktree（gitignore，未提交）；因 `DATABASE_URL`/`REDIS_URL` 用非默认端口 5433/6380（避让同机 wire1 worktree 已占用的默认 5432/6379），临时建了本地不提交的 `docker-compose.override.yml`（用 compose spec `!override` 整体替换端口列表，验证结束后已删除，`git status` 确认干净）。
2. `docker compose -p fin6 up -d postgres redis` → `pg_isready` 确认就绪 → `pnpm --filter api migration:run`（9 个既有迁移全部执行成功，本卡未新增/修改任何迁移文件）→ `pnpm --filter api build`（`tsc` 编译无报错）→ `node apps/api/dist/main.js`。
3. 启动日志关键行：
   ```
   [InstanceLoader] NotificationModule dependencies initialized
   [InstanceLoader] ApprovalModule dependencies initialized
   [InstanceLoader] TaskModule dependencies initialized
   [RoutesResolver] ApprovalController {/api/v1/approvals}
   [RoutesResolver] NotificationController {/api/v1/notification}
   [NestApplication] Nest application successfully started
   ```
   全程无任何 `UnknownDependenciesException`/DI 解析失败/metadata 报错。
4. curl 验证：`GET /api/v1/approvals` → 401，`GET /api/v1/notification/rules` → 401（鉴权拦截，证明路由真实可达、controller 真实挂载），`GET /health` → 200。
5. 已停止 node 进程 + `docker compose down` 清理容器/网络，工作区无遗留改动。

## 迁移

本卡未新增/修改任何 `apps/api/src/migrations/*` 文件（`git diff dev --stat -- apps/api/src/migrations` 为空），`verify-migration.mjs` 迁移真验非本卡必需项。boot 验证中已用既有 9 个迁移在全新空库上真实 `migration:run` 通过。

## 结论

PASS。T13↔T34 对接完成（`[待T34补充]` 全部消除，48h 超时升级真实落库+发通知，含幂等验证），MT-T13a since 窗口边界测试补齐（正反对照证明收窄机制真实生效），门禁全绿（268/268，0 skip 0 fail），真实 boot 干净启动。分支 `task/fin6` 未合并 dev，等待 leader 另派审计 agent。
