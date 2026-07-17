// S5 审计返修——"零外呼默认关"门禁的 mutation 自证（DELIVERY-S5-GATING.md）。
//
// 为什么 mock `TaskSyncReconciliationBatchService.runFullReconciliation()`
// 一个方法，就足以证明 `observe()`/`reconcileBinding()`/`notifyAdmins()`
// 三个真调飞书（或真调通知服务）的方法零调用？——全仓 grep 确认这三者在
// 生产代码里都只有唯一调用者，链路严格是单向、无分叉的：
//   `TaskSyncReconciliationCron.handleCron()`
//     → `TaskSyncReconciliationBatchService.runFullReconciliation()`（唯一调用者：本文件测的 handleCron）
//       → `runLocked()`
//         → `sweepActiveBindings()` → `reconcileOneBinding()`
//           → `TaskSyncService.reconcileBinding()`（唯一调用者：reconcileOneBinding）
//             → `TaskSyncObservationService.observe()`（唯一调用者：reconcileBinding；真调
//               `docx.readDocumentBody()`/`bitable.getRecord()`）
//         → `notifyAdmins()`（`runLocked()` 结尾同级调用，走真 `NotificationService.notify()`）
// 因此本文件只需要在 `TaskSyncReconciliationCron` 这一层验证："未开启时
// `runFullReconciliation` 调用次数为 0" —— 这在逻辑上等价于"observe/
// reconcileBinding/notifyAdmins 调用次数为 0"，因为生产代码里没有任何
// 绕过 `runFullReconciliation` 就能触达它们的路径。本文件刻意不装配真实
// `TaskSyncReconciliationBatchService`（那需要真实 Postgres advisory lock
// 连接，且该服务内部的 advisory lock/防重入/sweep 逻辑已由此前审计判定
// correct，不是本卡改动范围）——只做纯构造函数注入的桩件级单测，不启
// `AppModule`，不碰真飞书、真 Postgres。
//
// mutation 验红步骤（人工执行，非自动化 mutation 框架，记录于
// DELIVERY-S5-GATING.md）：把 `task-sync-reconciliation.cron.ts` 的
// `handleCron()` 开头 gating 分支临时还原成无条件调用
// `this.batch.runFullReconciliation(...)`，重跑本文件——"flag 未设置（默认）"
// 与"flag 显式 false"两个用例必须变红（`runFullReconciliation` 被调用，
// 断言 `not.toHaveBeenCalled()` 失败）；改回门禁后必须转绿。
import { TaskSyncReconciliationCron } from "./task-sync-reconciliation.cron";
import type {
  TaskSyncReconciliationBatchResult,
  TaskSyncReconciliationBatchService,
} from "./task-sync-reconciliation-batch.service";

const TASK_SYNC_WORKER_ENABLED_ENV = "TASK_SYNC_WORKER_ENABLED";

const FAKE_SUCCESS_RESULT: TaskSyncReconciliationBatchResult = Object.freeze({
  skipped: false,
  batchId: "11111111-1111-4111-8111-111111111111",
  scannedCount: 1,
  succeededCount: 1,
  failedCount: 0,
  conflictedCount: 0,
  recoveredCount: 0,
  missingBindingsCount: 0,
  orphanDocumentsCount: 0,
  missingBitableRecordsCount: 0,
});

interface BatchServiceMock {
  readonly runFullReconciliation: jest.Mock<
    Promise<TaskSyncReconciliationBatchResult>,
    [{ readonly source: "cron" | "manual" }?]
  >;
}

function buildBatchMock(): BatchServiceMock {
  return { runFullReconciliation: jest.fn() };
}

function buildCron(batchMock: BatchServiceMock): TaskSyncReconciliationCron {
  return new TaskSyncReconciliationCron(
    batchMock as unknown as TaskSyncReconciliationBatchService,
  );
}

describe("TaskSyncReconciliationCron.handleCron — S5 default-closed gating (zero Feishu egress)", () => {
  let ambientValue: string | undefined;

  beforeEach(() => {
    ambientValue = process.env[TASK_SYNC_WORKER_ENABLED_ENV];
  });

  afterEach(() => {
    if (ambientValue === undefined) delete process.env[TASK_SYNC_WORKER_ENABLED_ENV];
    else process.env[TASK_SYNC_WORKER_ENABLED_ENV] = ambientValue;
  });

  it("flag unset (real production default): never calls runFullReconciliation — zero observe/reconcileBinding/notifyAdmins", async () => {
    delete process.env[TASK_SYNC_WORKER_ENABLED_ENV];
    const batchMock = buildBatchMock();
    const cron = buildCron(batchMock);

    await cron.handleCron();

    expect(batchMock.runFullReconciliation).not.toHaveBeenCalled();
  });

  it('flag explicitly "false": same skip behavior as unset', async () => {
    process.env[TASK_SYNC_WORKER_ENABLED_ENV] = "false";
    const batchMock = buildBatchMock();
    const cron = buildCron(batchMock);

    await cron.handleCron();

    expect(batchMock.runFullReconciliation).not.toHaveBeenCalled();
  });

  it('flag "FALSE" (case-insensitive per resolveTaskSyncWorkerEnabled): still skips', async () => {
    process.env[TASK_SYNC_WORKER_ENABLED_ENV] = "FALSE";
    const batchMock = buildBatchMock();
    const cron = buildCron(batchMock);

    await cron.handleCron();

    expect(batchMock.runFullReconciliation).not.toHaveBeenCalled();
  });

  it('flag "true": proceeds and calls runFullReconciliation({ source: "cron" }) exactly once', async () => {
    process.env[TASK_SYNC_WORKER_ENABLED_ENV] = "true";
    const batchMock = buildBatchMock();
    batchMock.runFullReconciliation.mockResolvedValue(FAKE_SUCCESS_RESULT);
    const cron = buildCron(batchMock);

    await cron.handleCron();

    expect(batchMock.runFullReconciliation).toHaveBeenCalledTimes(1);
    expect(batchMock.runFullReconciliation).toHaveBeenCalledWith({
      source: "cron",
    });
  });

  it('flag "TRUE" (case-insensitive): proceeds identically to "true"', async () => {
    process.env[TASK_SYNC_WORKER_ENABLED_ENV] = "TRUE";
    const batchMock = buildBatchMock();
    batchMock.runFullReconciliation.mockResolvedValue(FAKE_SUCCESS_RESULT);
    const cron = buildCron(batchMock);

    await cron.handleCron();

    expect(batchMock.runFullReconciliation).toHaveBeenCalledTimes(1);
  });

  it("flag set to an invalid value: resolveTaskSyncWorkerEnabled rejects fail-closed, batch still never called", async () => {
    process.env[TASK_SYNC_WORKER_ENABLED_ENV] = "yes";
    const batchMock = buildBatchMock();
    const cron = buildCron(batchMock);

    await expect(cron.handleCron()).rejects.toThrow(TASK_SYNC_WORKER_ENABLED_ENV);

    expect(batchMock.runFullReconciliation).not.toHaveBeenCalled();
  });

  it("flag on but the batch reports skipped (advisory lock contention): logs without throwing — pre-existing behavior untouched by gating", async () => {
    process.env[TASK_SYNC_WORKER_ENABLED_ENV] = "true";
    const batchMock = buildBatchMock();
    batchMock.runFullReconciliation.mockResolvedValue(
      Object.freeze({
        skipped: true,
        batchId: null,
        scannedCount: 0,
        succeededCount: 0,
        failedCount: 0,
        conflictedCount: 0,
        recoveredCount: 0,
        missingBindingsCount: 0,
        orphanDocumentsCount: 0,
        missingBitableRecordsCount: 0,
      }),
    );
    const cron = buildCron(batchMock);

    await expect(cron.handleCron()).resolves.toBeUndefined();

    expect(batchMock.runFullReconciliation).toHaveBeenCalledTimes(1);
  });
});
