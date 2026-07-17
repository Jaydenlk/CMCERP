// G65：`onApplicationShutdown()` 优雅关闭挂起真bug 的 mutation 自证。
//
// 真bug（修复前）：`onApplicationShutdown()` 是裸 `await this.active`——
// 若在飞 tick（`tick()`）因 DB/外部依赖卡住而永不 resolve，
// `app.close()`/redeploy 会永久挂起，需要强杀部署进程。
//
// 本文件只测"关闭时怎么等"，不碰 `tick()` 内部的
// ensureAttempts/recoverExpiredLeases/claimWaitingBindingDue/dispatch 业务
// 逻辑——`tick()` 的第一条语句就是 `this.dataSource.query(...)`
// （`ensureAttemptsForNewRecipients()`），用可控的 dataSource 桩件直接摆布
// `this.active` 到底 resolve 还是永不 resolve，不需要真数据库、不启
// AppModule，不会 hang。
import "reflect-metadata";
import { Logger } from "@nestjs/common";
import type { DataSource } from "typeorm";
import {
  AnnouncementDeliveryRecoveryService,
  SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS,
} from "./announcement-delivery-recovery.service";
import type { AnnouncementDeliveryStore } from "./announcement-delivery.store";
import type { AnnouncementFeishuDispatcher } from "./announcement-feishu.dispatcher";
import type { AnnouncementInAppDispatcher } from "./announcement-in-app.dispatcher";

// jest.useFakeTimers() 只接管 `globalThis.setTimeout` 之后的调用；提前把
// 真实定时器函数存一份，watchdog 用它调度——不受本文件内 fake timers 状态
// 影响，保证"红"路径（bug 复现）不会真的把测试进程挂死，而是在有限真实
// 墙钟时间内以失败断言收场。
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

/**
 * 用真实定时器给 `promise` 兜一个墙钟截止时间：谁先谁赢。赢家/输家任一方
 * 落定后都清掉真实 timer 句柄，不让它继续占着事件循环到自然到期
 * （否则 Jest 进程要多等到 `ms` 才能干净退出）。
 */
async function withRealWatchdog<T>(promise: Promise<T>, ms: number): Promise<T | "WATCHDOG_TIMEOUT"> {
  let timer: NodeJS.Timeout | undefined;
  const watchdog = new Promise<"WATCHDOG_TIMEOUT">((resolve) => {
    timer = realSetTimeout(() => resolve("WATCHDOG_TIMEOUT"), ms);
  });
  try {
    return await Promise.race([promise, watchdog]);
  } finally {
    if (timer !== undefined) realClearTimeout(timer);
  }
}

function dataSourceWithQuery(query: () => Promise<readonly unknown[]>): DataSource {
  return { query } as unknown as DataSource;
}

function unusedStore(): AnnouncementDeliveryStore {
  return {
    ensureAttempts: async () => undefined,
    recoverExpiredLeases: async () => [],
    claimWaitingBindingDue: async () => [],
    listDue: async () => [],
  } as unknown as AnnouncementDeliveryStore;
}

function unusedFeishuDispatcher(): AnnouncementFeishuDispatcher {
  return {} as unknown as AnnouncementFeishuDispatcher;
}

function unusedInAppDispatcher(): AnnouncementInAppDispatcher {
  return {} as unknown as AnnouncementInAppDispatcher;
}

function service(dataSource: DataSource): AnnouncementDeliveryRecoveryService {
  return new AnnouncementDeliveryRecoveryService(
    dataSource,
    unusedStore(),
    unusedFeishuDispatcher(),
    unusedInAppDispatcher(),
    { recoveryIntervalSeconds: 30, recoveryBatchSize: 20, deliveryExpiryHours: 72 },
  );
}

describe("AnnouncementDeliveryRecoveryService onApplicationShutdown (G65)", () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("returns immediately when there is no in-flight tick", async () => {
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const target = service(dataSourceWithQuery(async () => []));

    const outcome = await withRealWatchdog(
      target.onApplicationShutdown().then(() => "RESOLVED" as const),
      2_000,
    );

    expect(outcome).toBe("RESOLVED");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("awaits the active tick and does not warn when it finishes before the timeout", async () => {
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    let released: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      released = resolve;
    });
    const target = service(
      dataSourceWithQuery(async () => {
        await gate;
        return [];
      }),
    );

    const active = target.runOnce();
    const shutdown = target.onApplicationShutdown();
    released?.();
    await active;

    const outcome = await withRealWatchdog(shutdown.then(() => "RESOLVED" as const), 2_000);

    expect(outcome).toBe("RESOLVED");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  // ---- mutation-critical: 复现并锁死 G65 真bug ----
  //
  // 手动双向验证记录（不作为常驻测试，仅在此注释存证）：
  // 1) 把源码 `onApplicationShutdown()` 临时还原为裸
  //    `await this.active;`（去掉 Promise.race 超时保护）后单独跑本用例：
  //    `outcome` 停在 watchdog 的 "WATCHDOG_TIMEOUT"，
  //    `expect(outcome).toBe("RESOLVED")` 断言失败——红，证明测试真拦住了
  //    "在飞 tick 永不 resolve 导致 shutdown 永久挂起"这个真bug。
  // 2) 还原修复后重跑：`outcome === "RESOLVED"` 且在
  //    `SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS` 窗口内返回、并记了 WARN——绿。
  it("resolves within the shutdown timeout window and logs a WARN when the active tick never resolves", async () => {
    jest.useFakeTimers();
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const target = service(
      // 模拟卡住的 tick：DB/外部依赖挂住，Promise 永不 resolve/reject。
      dataSourceWithQuery(() => new Promise<never>(() => undefined)),
    );

    void target.runOnce();
    const shutdown = target.onApplicationShutdown();
    const advance = jest.advanceTimersByTimeAsync(SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS);

    const outcome = await withRealWatchdog(
      Promise.all([shutdown, advance]).then(() => "RESOLVED" as const),
      3_000,
    );

    expect(outcome).toBe("RESOLVED");
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(`${SHUTDOWN_ACTIVE_TICK_TIMEOUT_MS}ms`),
    );
  }, 8_000);
});
