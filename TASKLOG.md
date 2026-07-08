# TASKLOG — fin6 (task/fin6, based on dev@9b20953)

## 已完成
- 任务A：T13↔T34 对接
  - `ApprovalModule` 导入 `NotificationModule`，`ApprovalService` 构造函数注入
    `EscalationService`。
  - `ApprovalService.scanOverdueCreativeVideoReviews()` 对每条真正超时
    （48h）且双审未齐全的候选，额外调用 `EscalationService.checkAndEscalate()`
    真实写入 `EscalationRecord` 并经 `NotificationService.notify()` 派发通知
    （幂等，复用既有 `(sourceTaskId, sourceType)` 去重）。
  - 候选参数新增 `escalatedToMemberId`（调用方提供，同
    `EscalationService.scanCreativeVideoDualReviewTimeouts()` 既有职责边界，
    "谁是主席"的组织解析不下沉本服务）。
  - 消除 `apps/api/src` 内全部 3 处 `[待T34补充]` 字面标记
    （`approval-escalation.event.ts` / `approval.spec.ts` /
    `escalation.service.ts`），改写为对接完成说明。
  - `approval.spec.ts` "48 小时超时升级"用例、`task.spec.ts` 同名用例
    改为真实断言：`EscalationRecord` 落库 + `sourceType`/`thresholdHours`/
    `escalatedToMemberId` 字段核对 + 幂等重复扫描不重复生成（非仅日志/仅
    内存事件）。
  - `notification.spec.ts` 尾部"T13 回填范围说明"过时注释更新为"fin6 对接
    已完成"说明，测试本身不改（该测试覆盖的是 notification 自身独立扫描
    路径 `scanCreativeVideoDualReviewTimeouts()`，与 approval 对接调用复用
    同一条 `checkAndEscalate()` 原语/同一张表，不是重复实现）。
  - `fake-approval-db.ts` / `fake-task-db.ts` 补齐 `EscalationService`/
    `NotificationService` 完整依赖面的 fake repo（Task/TaskType/
    ImAccountBinding/NotificationRule/NotificationRecord/EscalationRecord）。
  - commit: `d2a9434 feat(fin6): T13<->T34 对接——48h超时升级真实写入 EscalationRecord`
  - GATES: `--mod approval\.spec\.ts$ --expect 9`（9/9）+
    `--mod notification\.spec\.ts$ --expect 22`（22/22）+
    `--regress-min 267`（267/267，0 skip 0 fail）+
    `--residue 待T34补充`（0 命中）→ `GATES_RESULT_JSON {"pass":true}`。

- 任务B：MT-T13a since 窗口边界测试
  - 新增 1 条锚定测试于 `task.spec.ts`（`POST /tasks/:id/review` 组）：创意
    视频双审任务第一轮仅部长通过、指导老师要求返工（`rework_required` →
    `reworking`）；返工重新提交后进入第二轮 `pending_review`（新
    `TaskStateLog`，`since` cycleStart 前移）；第二轮仅指导老师审批通过，
    部长未在本轮重审。
  - 端到端 HTTP 层断言：第二轮指导老师审批后 `Task.status` 仍停留
    `pending_review`（未被第一轮陈旧的部长 approved 记录误判为双审齐全，
    未误判 `completed`，红线）。
  - 独立对照复核：以第二轮真实 cycleStart 为 `since` 时
    `evaluateCreativeVideoDualReviewCompletion()` 判定未齐全；不传
    `since`（退化为全量历史查询）时同一批数据被误判为齐全——两次对照
    证明"收窄"这一行为本身确实生效，不是两轮巧合都不齐全。
  - commit: `3497be6 feat(fin6): MT-T13a since窗口收窄边界测试`
  - GATES 重跑：回归 268/268（267 基线 + 1 新增），0 skip 0 fail，其余步骤
    同上不变。

- 真实 boot 验证（§2.6）
  - `.env` 从 mediahub 根目录复制到 worktree（gitignore，未提交）；发现
    `.env` 的 `DATABASE_URL`/`REDIS_URL` 用 5433/6380（避让同机 wire1
    worktree 已占用的默认 5432/6379），临时建了一个不提交的
    `docker-compose.override.yml`（用 compose spec `!override` 标签整体替换
    ports 列表，验证后已删除，`git status` 干净）。
  - `docker compose -p fin6 up -d postgres redis` → `pnpm --filter api
    migration:run`（9 个迁移全部执行成功，无新增迁移）→
    `pnpm --filter api build` → `node dist/main.js`。
  - 启动日志：`ApprovalModule dependencies initialized`、
    `NotificationModule dependencies initialized`、`TaskModule dependencies
    initialized` 均无报错；`ApprovalController {/api/v1/approvals}`、
    `NotificationController {/api/v1/notification}` 路由正确挂载；末行
    `Nest application successfully started`，无任何
    `UnknownDependenciesException`/DI/metadata 报错。
  - curl 验证：`GET /api/v1/approvals` → 401、`GET
    /api/v1/notification/rules` → 401（鉴权拦截，证明路由真实可达）、
    `GET /health` → 200。
  - 已停止进程 + `docker compose down` 清理容器，工作区干净。

- 未新增/修改任何 `apps/api/src/migrations/*` 文件（`git diff dev --stat --
  apps/api/src/migrations` 为空），迁移真验（`verify-migration.mjs`）非本卡
  必需项，已跳过。

- 已写 `FIN6.md` 交付报告。

## 验证坐标
- Gates 命令：`node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --mod
  "modules/approval/approval\.spec\.ts$" --expect 9 --mod
  "modules/notification/notification\.spec\.ts$" --expect 22 --regress-min
  267 --residue "待T34补充"` → `GATES_RESULT_JSON {"pass":true}`（268/268
  回归）。
- Boot 命令：`docker compose -p fin6 up -d postgres redis` + `pnpm --filter
  api migration:run` + `pnpm --filter api build` + `node
  apps/api/dist/main.js`，观察启动日志无 DI/metadata 报错，出现 `Nest
  application successfully started` 后关进程 + `docker compose down`。
- 残留扫描：`grep -rn "待T34补充" apps/api/src` → 0 命中。

# T18 断点记录

- 已完成：T18 全部交付物，gates.mjs 全绿（锚定31/回归318），迁移真验 pass:true，boot+curl 401 验证通过。任务完成，DELIVER-T18.md 已写。
- 下一步：无（等待 leader 派审计，不自行合 dev）。
- 验证坐标：`node "E:\Agent program\CMC_ERP\scripts\gates.mjs" --mod "(equipment|equipment-conflict)\.spec\.ts$" --expect 31 --regress-min 267`；迁移 `node "E:\Agent program\CMC_ERP\scripts\verify-migration.mjs" --reverts 1`。分支 task/t18，HEAD=7dfca8d。
