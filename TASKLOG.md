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

## 下一步
- 任务B：MT-T13a since 窗口边界测试（同一任务两轮 pending_review + 上一轮
  陈旧 ApprovalRecord，断言 since 收窄后不误判为本轮）。
- 真实 boot 验证（§2.6）：build + `node apps/api/dist/main.js`
  （docker compose up -d postgres/redis），确认无 DI/metadata 报错。
- 本卡未新增/修改迁移文件，迁移真验非必需（需在 boot 验证后再次确认无
  新增 `apps/api/src/migrations/*`）。
- 写 FIN6.md 交付报告。

## 验证坐标
- Gates 命令：见上文"已完成"最后一条。
- Boot 命令：`pnpm --filter api build && docker compose up -d postgres redis`
  （或已在跑的容器）+ `node apps/api/dist/main.js`，观察启动日志无
  `Nest can't resolve dependencies`/`UnknownDependenciesException` 等 DI 报错，
  出现 `Nest application successfully started` 后关进程。
