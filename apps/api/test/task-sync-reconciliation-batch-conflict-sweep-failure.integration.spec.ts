// S5 sol 补审回归（`AUDIT-S5-SOL-RE.md` Q3-B，"较重"/状态误报）——独立
// mutation 自证 spec，只验证一件事：`sweepConflictedBindings()` 内部逐
// binding 的异常必须真实反映进 `runLocked()` 的 `hasFailures`/批次 status
// 判定，绝不能被吞掉、绝不能让批次仍被判 `succeeded` 并推"全绿"通知。
//
// 补审原话（修复前的真实代码事实）："`sweepConflictedBindings()` 内部对每个
// binding 的 `resolveBindingConflict()` 异常单独 try/catch 只记日志...返回值
// 只是 `recovered` 计数，没有任何"失败计数"回传；而 `runLocked()` 的
// `hasFailures` 判定（:195-199）...完全不引用 `sweepConflictedBindings()`
// 的任何输出...如果当晚 active sweep 全部干净（零冲突零失败），但
// `sweepConflictedBindings()` 对每一个历史遗留 conflicted binding 的恢复
// 检查全部抛异常...批次状态依然会被判定为 `"succeeded"`（全绿），
// `notifyAdmins()` 依然会向管理员发一条"夜间对账批次全绿"的飞书消息"。
//
// 隔离手法：真 Postgres + `createSafeTestingModule` 冷启动真实
// `TaskSyncModule`（同 `task-sync-reconciliation-batch.integration.spec.ts`
// 同一判据），但用 `.overrideProvider(TaskSyncRunFinalizerService)` 把
// `resolveBindingConflict()` 换成一个总是抛异常的桩——只种一条
// `status='conflicted'` 的 binding、零 `status='active'` binding，这样
// active sweep 的 tally 全程保持 0/0/0/0（不需要任何飞书网络桩），把断言
// 精确锁定在"冲突恢复扫描异常"这一条路径上，不与 active sweep 的失败路径
// 混在一起。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { TestingModule } from "@nestjs/testing";
import { TypeOrmModule, getDataSourceToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AppDataSource } from "../src/data-source";
import { ALL_ENTITIES } from "../src/entities";
import { createSafeTestingModule } from "../test-support/safe-testing-module";
import { TaskSyncModule } from "../src/modules/task-sync/task-sync.module";
import { TaskSyncReconciliationBatchService } from "../src/modules/task-sync/task-sync-reconciliation-batch.service";
import { TaskSyncRunFinalizerService } from "../src/modules/task-sync/task-sync-run-finalizer.service";

function databaseUrl(): string {
  const configured = AppDataSource.options.url;
  if (typeof configured !== "string" || configured.trim().length === 0) {
    throw new Error("DATABASE_URL is required for this regression suite");
  }
  return configured;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

function quoteDatabase(database: string): string {
  if (!/^task_sync_cf_[0-9a-f]+$/u.test(database)) {
    throw new Error("Unsafe conflict-sweep-failure test database name");
  }
  return `"${database}"`;
}

/** 总是让 `resolveBindingConflict()` 抛异常的桩——精确复现补审描述的
 * "冲突恢复检查全挂"场景。其余方法本测试从不触达（0 条 active binding，
 * `reconcileOneBinding()`/`finalizeRun()` 不会被调用），故不需要实现。 */
class ThrowingFinalizerStub {
  callCount = 0;

  async resolveBindingConflict(bindingId: string): Promise<boolean> {
    this.callCount += 1;
    throw new Error(
      `mutation-injected failure: resolveBindingConflict always throws (binding=${bindingId})`,
    );
  }
}

describe("TaskSyncReconciliationBatchService — sweepConflictedBindings failures must not report a succeeded/all-clear batch (S5 sol-audit Q3-B regression)", () => {
  jest.setTimeout(60_000);

  const database = `task_sync_cf_${randomUUID().replaceAll("-", "")}`;
  let admin: DataSource;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let batchService: TaskSyncReconciliationBatchService;
  let finalizerStub: ThrowingFinalizerStub;

  beforeAll(async () => {
    const baseUrl = databaseUrl();
    admin = new DataSource({ type: "postgres", url: baseUrl, entities: [] });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${quoteDatabase(database)}`);
    const url = databaseUrlFor(baseUrl, database);
    const setup = new DataSource({
      type: "postgres",
      url,
      entities: ALL_ENTITIES,
      migrations: AppDataSource.options.migrations,
      synchronize: false,
    });
    await setup.initialize();
    await setup.runMigrations({ transaction: "each" });
    await setup.destroy();

    finalizerStub = new ThrowingFinalizerStub();

    // Zero `active` bindings are ever seeded in this suite, so
    // `sweepActiveBindings()` never calls `observe()`/`reconcileBinding()`
    // (no Feishu client is ever constructed) and `notifyAdmins()` finds no
    // seeded chair/admin (`incidentRecipients.resolve()` returns empty),
    // so it warns and returns without sending — no `FEISHU_*` env vars or
    // local HTTP simulator are needed at all for this suite to be
    // deterministic and hermetic.
    moduleRef = await createSafeTestingModule({
      imports: [
        TypeOrmModule.forRoot({ type: "postgres", url, entities: ALL_ENTITIES }),
        TaskSyncModule,
      ],
    })
      .overrideProvider(TaskSyncRunFinalizerService)
      .useValue(finalizerStub)
      .compile();
    await moduleRef.init();
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    batchService = moduleRef.get(TaskSyncReconciliationBatchService);
  });

  afterAll(async () => {
    if (moduleRef) await moduleRef.close();
    if (admin?.isInitialized) {
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabase(database)} WITH (FORCE)`);
      await admin.destroy();
    }
  });

  async function seedConflictedBinding(): Promise<string> {
    const marker = randomUUID().slice(0, 8);
    const creatorMemberId = randomUUID();
    const taskTypeId = randomUUID();
    const taskId = randomUUID();
    const bindingId = randomUUID();
    await dataSource.query(
      `INSERT INTO "members" (
        "id","name","studentId","grade","phone","department","baseRole","status","authProvider"
      ) VALUES ($1,$2,$3,'2024',$4,'video','staff','active','invite_code')`,
      [creatorMemberId, `CF Member ${marker}`, `SYNC-CF-${marker}`, `139${marker.padStart(8, "0")}`],
    );
    await dataSource.query(
      `INSERT INTO "task_types" ("id","code","displayName","deliveryReviewMode")
       VALUES ($1,$2,'Conflict Sweep Failure Test','department_head_only')`,
      [taskTypeId, `cf-sweep-${marker}`],
    );
    await dataSource.query(
      `INSERT INTO "tasks" (
        "id","taskNo","title","taskTypeId","shootStartAt","shootLocation","deliverableType",
        "deliverableDeadline","priority","sourceChannel","createdByMemberId","status"
      ) VALUES ($1,$2,'Baseline title',$3,clock_timestamp(),'test','document',
        '2030-01-02T03:04:05.000Z','medium','web_manual',$4,'pending_dispatch')`,
      [taskId, `TASK-CF-${marker}`, taskTypeId, creatorMemberId],
    );
    // Deliberately `status='conflicted'` from the start (no snapshot/sync-run
    // history needed — `sweepConflictedBindings()` only reads the binding's
    // `id`/`status` via `fetchBindingPage()`, then hands the id straight to
    // the (stubbed) finalizer, never touching `currentSnapshotId`).
    await dataSource.query(
      `INSERT INTO "task_sync_bindings" (
        "id","taskId","documentId","bitableAppToken","bitableTableId","bitableRecordId","status"
      ) VALUES ($1,$2,'doc-test','app-test','table-test','record-test','conflicted')`,
      [bindingId, taskId],
    );
    return bindingId;
  }

  it("marks the batch failed (not succeeded) and records no recovery when every conflicted-binding recovery check throws", async () => {
    const bindingId = await seedConflictedBinding();

    const result = await batchService.runFullReconciliation({ source: "cron" });

    expect(result.skipped).toBe(false);
    // Active sweep never ran against anything — isolates the assertion to
    // the conflict-sweep failure path, not a mix with active-sweep failures.
    expect(result.scannedCount).toBe(0);
    expect(result.failedCount).toBe(0);
    // The throwing stub never returns `true`, so nothing was recovered.
    expect(result.recoveredCount).toBe(0);
    expect(finalizerStub.callCount).toBeGreaterThan(0);

    const batchRows = await dataSource.query(
      `SELECT "status","summary","recoveredCount" FROM "sync_batches" WHERE "id"=$1`,
      [result.batchId],
    );
    expect(batchRows).toHaveLength(1);
    // This is the actual regression assertion: before the fix, `hasFailures`
    // never referenced `sweepConflictedBindings()`'s output at all, so this
    // row would be `"succeeded"` here despite every conflict-recovery check
    // having thrown.
    expect(batchRows[0].status).not.toBe("succeeded");
    expect(batchRows[0].status).toBe("failed");
    // The rendered summary must not claim "全绿" (all-clear) — that label is
    // exactly what would have gone out in the false "all green" admin
    // notification the sol audit flagged.
    expect(batchRows[0].summary).not.toContain("全绿");

    // The conflicted binding must still be `conflicted` — the throwing
    // finalizer stub never got a chance to flip it back to active.
    const bindingStatus = await dataSource.query(
      `SELECT "status" FROM "task_sync_bindings" WHERE "id"=$1`,
      [bindingId],
    );
    expect(bindingStatus).toEqual([{ status: "conflicted" }]);
  });

  // Secondary, related fix bundled with #1 in the same return-fix pass (sol
  // audit Q3 point 4 / Q4, AUDIT-S5-SOL-RE.md): `runLocked()` previously had
  // no top-level try/catch between the `insert(status:'processing')` and the
  // final `update(...终态...)` — any uncaught exception there (not just a
  // killed process) left the `sync_batches` row stuck in `processing`
  // forever. This is a *different* failure surface than the per-binding
  // try/catch already covering `reconcileOneBinding()`/
  // `sweepConflictedBindings()`'s inner loop — this test forces a failure
  // *outside* any inner try/catch, in `fetchBindingPage()`'s SQL itself, by
  // temporarily renaming the table it queries out from under it.
  it("does not leave the sync_batches row stuck in processing when a top-level query fails mid-sweep (outside any per-binding try/catch)", async () => {
    await dataSource.query(
      `ALTER TABLE "task_sync_bindings" RENAME TO "task_sync_bindings_renamed_for_test"`,
    );
    try {
      await expect(
        batchService.runFullReconciliation({ source: "cron" }),
      ).rejects.toThrow(/task_sync_bindings/);
    } finally {
      await dataSource.query(
        `ALTER TABLE "task_sync_bindings_renamed_for_test" RENAME TO "task_sync_bindings"`,
      );
    }

    const rows = await dataSource.query(
      `SELECT "status","summary","finishedAt" FROM "sync_batches" ORDER BY "startedAt" DESC LIMIT 1`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].status).not.toBe("processing");
    expect(rows[0].status).toBe("failed");
    expect(rows[0].finishedAt).not.toBeNull();
    expect(rows[0].summary).toContain("异常终止");
  });
});
