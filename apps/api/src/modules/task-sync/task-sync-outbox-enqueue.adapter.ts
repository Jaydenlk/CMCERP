// `TaskSyncPendingOutboxEnqueueAdapter` — 生产 DI 里 `TASK_SYNC_OUTBOX_ENQUEUE_PORT`
// 的临时实现（Task4F-S5 卡）。
//
// 背景：`TaskSyncService`（对账引擎）构造依赖 `TaskSyncOutboxEnqueuePort`
// （见 `task-sync.service.ts` 顶部同名 interface），生产实现应当是
// `TaskSyncOutboxQueue`（`task-sync-outbox.queue.ts`，真正把"唤醒"投进
// BullMQ）——但那个类只能通过 `TaskSyncWorkerModule.register()` 取得，
// 而该注册需要拍板 `bullPrefix` 并把 worker 挂进 `app.module.ts`，属于
// S6（生产 composition）范围；S5 任务卡"撞车避让"一节明确写明 S5 不碰
// `app.module.ts` 的 worker 装配，避免与 S6 撞车。
//
// 这不是"偷工减料"跳过功能：`TaskSyncService.produce()` 无论如何都会把
// 待处理行真实持久化进 `sync_outbox`（`status='pending'`），这一行是否
// 存在完全不依赖本适配器是否成功"唤醒"了某个 worker——`enqueue()` 唯一
// 的作用是让 BullMQ 提前处理，纯粹是时延优化。等 S6 真正把
// `TaskSyncWorkerModule` 挂进 `app.module.ts` 后，
// `TaskSyncOutboxRecoveryService.onApplicationBootstrap()`
// （见 `task-sync-outbox-recovery.service.ts` `recoverAndEnqueue()`）会做
// 一次全量 `store.listWakeups()` 扫描，把当前所有 `pending`/`retry_wait`
// 行重新投递——也就是说，即便本适配器在 S5→S6 过渡期间什么都不做，S6
// 接线后的第一次 worker 启动也会把这段时间产生的全部待处理行捞起来处理，
// 不会丢单，只是多等一段时间（最多到 S6 上线为止）。
//
// 因此本类只做「记录一条可观测日志」，不建立任何 Redis/BullMQ 连接，避免
// S5 顺手做了本应由 S6 拍板的队列装配决策。
import { Injectable, Logger } from "@nestjs/common";
import type { TaskSyncOutboxEnqueuePort } from "./task-sync.service";
import type { TaskSyncOutboxWakeup } from "./task-sync-outbox.store";

@Injectable()
export class TaskSyncPendingOutboxEnqueueAdapter
  implements TaskSyncOutboxEnqueuePort
{
  private readonly logger = new Logger(
    TaskSyncPendingOutboxEnqueueAdapter.name,
  );

  enqueue(wakeup: TaskSyncOutboxWakeup): Promise<void> {
    this.logger.debug(
      `[task-sync] Outbox 待处理行已持久化，等待 S6 worker 挂载后消费` +
        `（outboxId=${wakeup.outboxId}）`,
    );
    return Promise.resolve();
  }
}
