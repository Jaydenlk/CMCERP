// `TaskSyncReconciliationBatchService` — Task4F-S5 夜间对账批量入口的真正
// 编排逻辑（`task-sync-reconciliation.cron.ts` 只做 `@Cron` 转调，不含任何
// 业务逻辑，同 `delegation-timeout.cron.ts`/`retention-cleanup.cron.ts` 既有
// 分工先例）。
//
// docs/18 §5.3："默认每天 Asia/Shanghai 03:00 执行全量增量对账...每轮输出
// 对账报告：扫描数、成功、失败、冲突、孤儿文档、缺失表格行、缺失 ERP 映射
// 及恢复结果。" —— `sync_batches` 表（`entities/sync-batch.entity.ts`）的
// 列名与这句话逐字对应（`scannedCount`/`succeededCount`/`failedCount`/
// `conflictedCount`/`orphanDocumentsCount`/`missingBitableRecordsCount`/
// `missingBindingsCount`/`recoveredCount`），本服务只是把这张早已设计好的
// 表真正填起来。
//
// 防重入设计：用 PostgreSQL session 级 advisory lock
// （`pg_try_advisory_lock`，非阻塞尝试版本）而非应用内存标志位——本项目的
// 既有 cron 先例（`delegation-timeout.cron.ts`/`retention-cleanup.cron.ts`/
// `daily-digest.cron.ts`）都没有防重入保护，无先例可抄；单纯的内存标志位
// 只能防同进程内重复，防不了未来多副本部署下两个实例同时打到 03:00。用
// 专属 `QueryRunner`（而非 `dataSource.query()`）拿到并全程持有同一条物理
// 连接，是因为 PostgreSQL session 级 advisory lock 的持有者是"连接"本身，
// 若加锁/解锁分别从连接池里各拿一条连接，解锁会作用在错误的 session 上，
// 根本不会释放最初持有的锁（同 `notification-required-delivery.store.ts`
// 里 `createQueryRunner()+connect()` 手动持有单一连接的既有写法）。
//
// `@nestjs/schedule` 6.x 的 `@Cron` 本身也支持 `waitForCompletion` 选项
// （阻止同一 CronJob 在上一次 tick 未完成前重复触发），本卡在
// `task-sync-reconciliation.cron.ts` 上一并打开——但那只能防"同一进程内
// node-cron 自己重复触发自己"，防不了多副本，也不是本服务可被
// mutation 测试单独验红的应用代码，因此本服务仍然自带一层可独立测试、
// 可独立掏空验证的 advisory lock 保护，两层防护互为补充，不互相替代。
//
// 范围：夜间"全量"批次遍历 `status='active'` 的 binding（任务卡逐字
// 要求"遍历所有 active binding"）；`status='conflicted'` 的 binding 不进
// 正常对账循环（G37 字段级冻结生效期间，producer 会跳过被冻结字段，重新
// 全量对账它们价值有限），而是单独走"冲突恢复扫描"分支——对每个
// conflicted binding 调用 `TaskSyncRunFinalizerService.resolveBindingConflict()`
// （见 `12f3ac2` commit message 与 docs/14 §4 台账 G37 行"resolveBindingConflict
// 接线...留待 S5 卡面实现"）：若该 binding 名下全部 `sync_conflicts` 都已经
// 有对应 `sync_conflict_resolutions` 行，就把 binding 迁回 `active`，计入
// `recoveredCount`。**本服务不负责"人工怎么写 `sync_conflict_resolutions`"**
// ——那是一套独立的冲突裁决 UI/API（选哪一方值），目前生产侧完全没有任何
// 路径会写这张表（`12f3ac2` commit message 原文确认），本服务只提供"有人
// 已经在别处把冲突解决掉之后，系统自动发现并解冻 binding"的自动巡检，
// 交付报告"范围与已知缺口"一节已登记这条缺口。
import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { DataSource } from "typeorm";
import {
  SyncBatch,
  type SyncBatchStatus,
} from "./entities/sync-batch.entity";
import { SyncRun } from "./entities/sync-run.entity";
import {
  TaskSyncBinding,
  type TaskSyncBindingStatus,
} from "./entities/task-sync-binding.entity";
import { TaskSyncIncidentRecipientsService } from "./task-sync-incident-recipients.service";
import { TaskSyncRunFinalizerService } from "./task-sync-run-finalizer.service";
import { TaskSyncService } from "./task-sync.service";
import { NotificationService } from "../notification/notification.service";

/** PostgreSQL advisory lock key——本卡引入的第一处 advisory lock 用法，
 * 全仓 grep 确认当下没有其它调用方占用同一数字，无冲突风险。 */
const RECONCILIATION_LOCK_KEY = 823_450_001;

/** 单页扫描的 binding 数量上限（G38 M-3："游标分页与 I/O 并发上限"）。 */
const PAGE_SIZE = 50;

/** 单页内同时进行的 `reconcileBinding()` 并发数——`observe()` 会对飞书
 * 发出真实网络请求，无上限地并发会打爆下游 API 速率；数值参考既有
 * `TASK_SYNC_OUTBOX_RECOVERY_MAX_BATCHES` 同数量级的保守取值，本卡自行
 * 拍板（无更精确的既有依据，交付报告登记为可调项）。 */
const RECONCILE_CONCURRENCY = 5;

export interface TaskSyncReconciliationBatchResult {
  /** 上一批次仍在进行、本次被 advisory lock 挡下时为 true；此时其余字段
   * 均为 0/null，调用方不应把它们当作"本轮真实扫描结果"使用。 */
  readonly skipped: boolean;
  readonly batchId: string | null;
  readonly scannedCount: number;
  readonly succeededCount: number;
  readonly failedCount: number;
  readonly conflictedCount: number;
  readonly recoveredCount: number;
  readonly missingBindingsCount: number;
  readonly orphanDocumentsCount: number;
  readonly missingBitableRecordsCount: number;
}

interface ActiveSweepTally {
  scanned: number;
  succeeded: number;
  failed: number;
  conflicted: number;
}

const SKIPPED_RESULT: TaskSyncReconciliationBatchResult = Object.freeze({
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
});

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const lane = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      await worker(items[index] as T);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => lane()),
  );
}

@Injectable()
export class TaskSyncReconciliationBatchService {
  private readonly logger = new Logger(
    TaskSyncReconciliationBatchService.name,
  );

  constructor(
    private readonly dataSource: DataSource,
    private readonly taskSyncService: TaskSyncService,
    private readonly finalizer: TaskSyncRunFinalizerService,
    private readonly incidentRecipients: TaskSyncIncidentRecipientsService,
    private readonly notifications: NotificationService,
  ) {}

  async runFullReconciliation(
    input: { readonly source: "cron" | "manual" } = { source: "cron" },
  ): Promise<TaskSyncReconciliationBatchResult> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    try {
      const lockRows: unknown = await queryRunner.query(
        `SELECT pg_try_advisory_lock($1::bigint) AS "locked"`,
        [RECONCILIATION_LOCK_KEY],
      );
      const locked =
        Array.isArray(lockRows) &&
        lockRows.length === 1 &&
        (lockRows[0] as { readonly locked?: unknown })?.locked === true;
      if (!locked) {
        this.logger.warn(
          "[task-sync] 夜间对账批次跳过：上一轮批次仍在运行（advisory lock 未获取）",
        );
        return SKIPPED_RESULT;
      }
      try {
        return await this.runLocked(input);
      } finally {
        await queryRunner.query(
          `SELECT pg_advisory_unlock($1::bigint)`,
          [RECONCILIATION_LOCK_KEY],
        );
      }
    } finally {
      await queryRunner.release();
    }
  }

  private async runLocked(input: {
    readonly source: "cron" | "manual";
  }): Promise<TaskSyncReconciliationBatchResult> {
    const batchId = randomUUID();
    const requestKey = `cron:${new Date().toISOString()}:${batchId.slice(0, 8)}`;
    await this.dataSource.getRepository(SyncBatch).insert({
      id: batchId,
      requestKey,
      source: input.source,
      scope: "all",
      status: "processing",
    });

    // sol 补审 Q3 第 4 点/Q4（AUDIT-S5-SOL-RE.md）：`runLocked()` 从这里往下
    // 到最终 `update(...终态...)` 之间此前没有任何顶层 try/catch —— 不只是
    // 进程被强杀，`fetchBindingPage()` 之类的分页 SQL 本身抛异常也会让这段
    // 代码直接向上抛出，导致这一行 `sync_batches` 永久停在 `processing`
    // （下一晚的 advisory lock 判定不看 status，不会被这一行僵尸挡住，但
    // 会让运营侧无法区分"正在运行"和"进程中断留下的僵尸"）。用 try/catch
    // 包住整段，未捕获异常时把这一行标 failed（沿用既有 summary 列记录原因，
    // 不新增列/不动 schema），再原样重新抛出——调用方（cron/advisory lock
    // 释放逻辑）行为不变，只是不再留下永久 processing 的僵尸行。
    try {
      const activeTally = await this.sweepActiveBindings(batchId);
      const conflictSweep = await this.sweepConflictedBindings();
      const recoveredCount = conflictSweep.recovered;

      const batchRow = await this.dataSource
        .getRepository(SyncBatch)
        .findOneByOrFail({ id: batchId });
      // sol 补审 Q3-B（AUDIT-S5-SOL-RE.md 第 49/87 行，"较重"/状态误报）：此前
      // `hasFailures` 完全不引用 `sweepConflictedBindings()` 的任何输出——一晚
      // "冲突恢复检查全挂"的批次仍会被判 succeeded、向管理员推"全绿"通知。
      // 修：conflictSweep.failed（本轮冲突恢复扫描里逐 binding 异常的计数）
      // 现在真实参与 hasFailures 判定；SyncBatchStatus 枚举里没有 degraded
      // 这个态，沿用既有 active-sweep-failure 同款语义——判 failed。
      const hasFailures =
        activeTally.failed > 0 ||
        conflictSweep.failed > 0 ||
        batchRow.missingBindingsCount > 0 ||
        batchRow.orphanDocumentsCount > 0 ||
        batchRow.missingBitableRecordsCount > 0;
      const status: SyncBatchStatus = hasFailures
        ? "failed"
        : activeTally.conflicted > 0
          ? "conflicted"
          : "succeeded";
      const summary = this.renderSummary({
        scanned: activeTally.scanned,
        succeeded: activeTally.succeeded,
        failed: activeTally.failed,
        conflicted: activeTally.conflicted,
        recoveredCount,
        conflictSweepFailed: conflictSweep.failed,
        orphanDocumentsCount: batchRow.orphanDocumentsCount,
        missingBitableRecordsCount: batchRow.missingBitableRecordsCount,
        missingBindingsCount: batchRow.missingBindingsCount,
        status,
      });

      await this.dataSource
        .createQueryBuilder()
        .update(SyncBatch)
        .set({
          status,
          finishedAt: () => "clock_timestamp()",
          scannedCount: activeTally.scanned,
          succeededCount: activeTally.succeeded,
          failedCount: activeTally.failed,
          conflictedCount: activeTally.conflicted,
          recoveredCount,
          summary,
        })
        .where("id = :batchId", { batchId })
        .execute();

      await this.notifyAdmins(summary);

      return Object.freeze({
        skipped: false,
        batchId,
        scannedCount: activeTally.scanned,
        succeededCount: activeTally.succeeded,
        failedCount: activeTally.failed,
        conflictedCount: activeTally.conflicted,
        recoveredCount,
        missingBindingsCount: batchRow.missingBindingsCount,
        orphanDocumentsCount: batchRow.orphanDocumentsCount,
        missingBitableRecordsCount: batchRow.missingBitableRecordsCount,
      });
    } catch (error: unknown) {
      await this.markBatchFailed(batchId, error);
      throw error;
    }
  }

  /** 把仍停在 `processing` 的批次行标记为 `failed` 并原样保留原始异常给调用方——
   * 只在这一行确实还是 `processing`（WHERE 卫语句）时才写，避免覆盖一种边界场景：
   * 最终 update 已经把状态写成终态之后、`notifyAdmins()` 才抛的异常，不应该把一个
   * 其实已经正确落盘的 succeeded/conflicted/failed 行错误地改判成 failed。标记本身
   * 失败（比如那一刻连接也坏了）只记日志，不吞原始异常。 */
  private async markBatchFailed(batchId: string, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    try {
      await this.dataSource
        .createQueryBuilder()
        .update(SyncBatch)
        .set({
          status: "failed",
          finishedAt: () => "clock_timestamp()",
          summary: `夜间对账批次异常终止（未捕获错误，非"全绿"）：${message}`.slice(
            0,
            500,
          ),
        })
        .where("id = :batchId AND status = :processingStatus", {
          batchId,
          processingStatus: "processing",
        })
        .execute();
    } catch (markError: unknown) {
      this.logger.error(
        `[task-sync] batch=${batchId} 标记失败态本身也失败（原始异常仍会向上抛出）：` +
          `${markError instanceof Error ? markError.message : String(markError)}`,
      );
    }
  }

  private async sweepActiveBindings(
    batchId: string,
  ): Promise<ActiveSweepTally> {
    const tally: ActiveSweepTally = {
      scanned: 0,
      succeeded: 0,
      failed: 0,
      conflicted: 0,
    };
    let cursor: string | null = null;
    for (;;) {
      const page = await this.fetchBindingPage("active", cursor);
      if (page.length === 0) return tally;
      tally.scanned += page.length;
      await runWithConcurrency(page, RECONCILE_CONCURRENCY, (bindingId) =>
        this.reconcileOneBinding(bindingId, batchId, tally),
      );
      cursor = page[page.length - 1] as string;
      if (page.length < PAGE_SIZE) return tally;
    }
  }

  private async reconcileOneBinding(
    bindingId: string,
    batchId: string,
    tally: ActiveSweepTally,
  ): Promise<void> {
    try {
      const { runId } = await this.taskSyncService.reconcileBinding({
        bindingId,
        batchId,
        source: "system",
        scope: "full",
      });
      const run = await this.dataSource
        .getRepository(SyncRun)
        .findOneByOrFail({ id: runId });
      if (run.conflictCount > 0) tally.conflicted += 1;
      else if (run.failedCount > 0) tally.failed += 1;
      else tally.succeeded += 1;
    } catch (error: unknown) {
      tally.failed += 1;
      this.logger.error(
        `[task-sync] binding=${bindingId} 夜间对账失败：` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** 返回值不再是裸 `recovered` 计数——sol 补审 Q3-B（AUDIT-S5-SOL-RE.md）指出
   * 此前每个 binding 的异常只进日志，调用方 `runLocked()` 完全看不到"这一轮
   * 冲突恢复检查是不是全挂了"，导致状态误报。`failed` 现在真实向上游报告，
   * 由 `runLocked()` 的 `hasFailures` 判定消费。 */
  private async sweepConflictedBindings(): Promise<{
    readonly recovered: number;
    readonly failed: number;
  }> {
    let recovered = 0;
    let failed = 0;
    let cursor: string | null = null;
    for (;;) {
      const page = await this.fetchBindingPage("conflicted", cursor);
      if (page.length === 0) return { recovered, failed };
      for (const bindingId of page) {
        try {
          if (await this.finalizer.resolveBindingConflict(bindingId)) {
            recovered += 1;
          }
        } catch (error: unknown) {
          failed += 1;
          this.logger.error(
            `[task-sync] binding=${bindingId} 冲突恢复检查失败：` +
              `${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      cursor = page[page.length - 1] as string;
      if (page.length < PAGE_SIZE) return { recovered, failed };
    }
  }

  private async fetchBindingPage(
    status: TaskSyncBindingStatus,
    cursor: string | null,
  ): Promise<readonly string[]> {
    const qb = this.dataSource
      .getRepository(TaskSyncBinding)
      .createQueryBuilder("binding")
      .select("binding.id", "id")
      .where("binding.status = :status", { status })
      .orderBy("binding.id", "ASC")
      .limit(PAGE_SIZE);
    if (cursor !== null) qb.andWhere("binding.id > :cursor", { cursor });
    const rows = await qb.getRawMany<{ readonly id: string }>();
    return rows.map((row) => row.id);
  }

  private async notifyAdmins(content: string): Promise<void> {
    const adminIds = await this.incidentRecipients.resolve({ kind: "system" });
    if (adminIds.length === 0) {
      this.logger.warn(
        "[task-sync] 夜间对账汇总未发送：当前没有活跃主席/系统管理员可接收",
      );
      return;
    }
    await this.notifications.notify({
      triggerEvent: "task_sync_report",
      content,
      recipientMemberIdsOverride: [...adminIds],
      forceImmediate: true,
    });
  }

  private renderSummary(facts: {
    readonly scanned: number;
    readonly succeeded: number;
    readonly failed: number;
    readonly conflicted: number;
    readonly recoveredCount: number;
    readonly conflictSweepFailed: number;
    readonly orphanDocumentsCount: number;
    readonly missingBitableRecordsCount: number;
    readonly missingBindingsCount: number;
    readonly status: SyncBatchStatus;
  }): string {
    const label =
      facts.status === "succeeded"
        ? "全绿"
        : facts.status === "conflicted"
          ? "存在冲突"
          : "存在失败";
    // conflictSweepFailed>0 时必然已经把 status 判成 failed（见 runLocked 的
    // hasFailures），这里只是把"具体是哪一类失败"讲清楚，避免运维看到
    // "存在失败" 却在 failed/missingBindings/orphan/missingBitable 四个数字
    // 里都找不到任何非零值、误以为是系统 bug。
    const conflictSweepNote =
      facts.conflictSweepFailed > 0
        ? `，冲突恢复检查失败 ${facts.conflictSweepFailed}`
        : "";
    return (
      `夜间对账批次${label}：扫描 ${facts.scanned}，成功 ${facts.succeeded}，` +
      `失败 ${facts.failed}，冲突 ${facts.conflicted}，` +
      `孤儿文档 ${facts.orphanDocumentsCount}，` +
      `缺失表格行 ${facts.missingBitableRecordsCount}，` +
      `缺失 ERP 映射 ${facts.missingBindingsCount}，` +
      `恢复 ${facts.recoveredCount}${conflictSweepNote}。`
    );
  }
}
