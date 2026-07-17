// `TaskSyncReconciliationCron` — Task4F-S5 夜间对账批量入口的 `@Cron` 触发
// 器。同 `delegation-timeout.cron.ts`/`retention-cleanup.cron.ts` 既有分工
// 先例："真正的扫描逻辑"（`TaskSyncReconciliationBatchService.runFullReconciliation()`，
// 见该文件头部注释）与"定时触发"（本文件 `handleCron()`，仅转调，不新增
// 任何业务逻辑）分离——测试可以直接调用
// `TaskSyncReconciliationBatchService.runFullReconciliation()` 验证真实
// 对账/防重入场景，完全不需要装配 `ScheduleModule`；`@Cron` 装饰器本身在
// 未接入 `ScheduleModule` 的测试环境下只是元数据标注，不产生调度副作用
// （同两个先例文件头部注释逐条说明的既定行为）。
//
// 触发时刻：docs/18 §5.3"默认每天 Asia/Shanghai 03:00 执行全量增量对账"。
// `.env.example` 已登记 `TASK_SYNC_TIMEZONE=Asia/Shanghai`/
// `TASK_SYNC_CRON=0 3 * * *`，且 `config/external-integrations.ts` 的
// `resolveExternalIntegrationsConfig().sync` 用 `exact()` 对这两个变量做
// 白名单校验——但两者都只允许唯一合法值，且**真实 `mediahub/.env` 当前并
// 未设置这两个变量**（连同该函数要求的 `TASK_SYNC_RETRY_SECONDS` 等其余
// 必填项一起缺失，`resolveExternalIntegrationsConfig()` 调用会直接抛错）。
// `TaskSyncModule` 已经无条件挂在 `app.module.ts` 的 `PERSISTENT_DOMAIN_MODULES`
// 里（`DATABASE_URL`+`REDIS_URL` 都配置时即装配，真实 `.env` 两者都有），
// 若本文件在类顶层求值时调用该函数，会在真实环境下让整个 `AppModule`
// 装配失败——本卡不引入这个新的启动期崩溃面。因此这里直接用
// `CronExpression.EVERY_DAY_AT_3AM` 常量 + 显式 `timeZone: "Asia/Shanghai"`
// 选项写死（同 `retention-cleanup.cron.ts` 头部注释"未新增 `.env` 配置项"
// 的既定理由——这两个变量在 `.env.example` 里实质只有一个合法取值，与
// 硬编码常量在语义上等价，只是缺了运行期校验），效果与两个变量的文档值
// 完全一致，且不新增任何运行期 env 依赖。
//
// 防重入：`waitForCompletion: true` 是 `@nestjs/schedule` 6.x 内建选项，
// 阻止同一 CronJob 在上一次 tick 未跑完前重复触发——但这只能防"同一进程
// 内 node-cron 自己重复触发自己"，防不了未来多副本部署下两个实例同时打到
// 03:00。真正跨进程可靠的防重入保护在
// `TaskSyncReconciliationBatchService.runFullReconciliation()`
// 内部（PostgreSQL advisory lock，见该文件头部注释），本选项是免费的第二
// 层防线，不是本卡 mutation 测试要验证的对象。
import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { TaskSyncReconciliationBatchService } from "./task-sync-reconciliation-batch.service";

@Injectable()
export class TaskSyncReconciliationCron {
  private readonly logger = new Logger(TaskSyncReconciliationCron.name);

  constructor(
    private readonly batch: TaskSyncReconciliationBatchService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    name: "task-sync-reconciliation",
    timeZone: "Asia/Shanghai",
    waitForCompletion: true,
  })
  async handleCron(): Promise<void> {
    const result = await this.batch.runFullReconciliation({ source: "cron" });
    if (result.skipped) {
      this.logger.warn(
        "[task-sync] 03:00 对账 cron 触发但上一批次仍在进行，本轮跳过",
      );
      return;
    }
    this.logger.log(
      `[task-sync] 03:00 对账完成：扫描=${result.scannedCount} ` +
        `成功=${result.succeededCount} 失败=${result.failedCount} ` +
        `冲突=${result.conflictedCount} 恢复=${result.recoveredCount}`,
    );
  }
}
