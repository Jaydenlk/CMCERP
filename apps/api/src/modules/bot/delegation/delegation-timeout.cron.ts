// `DelegationTimeoutCron` — 委托超时扫描定时任务（docs/09 §3.3 步骤⑥）。
//
// 同 `../../privacy/retention-cleanup.cron.ts` 既有手法（该文件头部注释
// 逐条说明的分工方式）：把"真正的扫描逻辑"（`DelegationOrchestratorService
// .scanAndProcessTimeouts()`，时钟可注入、纯粹按参数 `now` 判定，见该方法
// 头部注释）与"定时触发"（本文件 `handleCron()`，仅转调，不新增任何业务
// 逻辑）分离——`delegation-orchestration.spec.ts` 测试直接调用
// `scanAndProcessTimeouts(adapter, fixedNow)` 验证双边界场景，完全不需要
// 装配 `ScheduleModule`，`@Cron` 装饰器本身在未接入 `ScheduleModule` 的
// 测试环境下只是元数据标注，不产生调度副作用。
//
// 触发频率：委托超时判定精度要求不高于分钟级（D3 默认窗口 1h），选用每 5
// 分钟扫描一次（`CronExpression.EVERY_5_MINUTES`）——足够及时提醒/超时，
// 又不会造成数据库轮询压力（同量级参考：`DAILY_DIGEST_CRON_HOUR` 是天级，
// 委托超时窗口是小时级，5 分钟粒度在两者之间合理，未新增 `.env` 配置项，
// 同 `retention-cleanup.cron.ts` 头部注释"避免无凭据擅自新增未登记环境
// 变量"的既定纪律）。
//
// 本文件**未**接入 `app.module.ts`（同 `DelegationModule` 头部注释既定
// worktree 纪律：`DelegationModule` 本身不注册进 `app.module.ts`，本 cron
// 作为 `DelegationModule` 的 provider 之一自然继承同一降级/未接线状态，
// leader 集成阶段与 `BotModule`/`DelegationModule` 一并决定是否启用
// `ScheduleModule.forRoot()`——`app.module.ts` 是否已装配
// `ScheduleModule` 不在本卡改动范围内）。
import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { FeishuAdapter } from "../../im-gateway/feishu/feishu.adapter";
import { DelegationOrchestratorService } from "./delegation-orchestrator.service";

@Injectable()
export class DelegationTimeoutCron {
  private readonly logger = new Logger(DelegationTimeoutCron.name);

  constructor(
    private readonly delegationOrchestrator: DelegationOrchestratorService,
    private readonly feishuAdapter: FeishuAdapter,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async handleCron(): Promise<void> {
    const result = await this.delegationOrchestrator.scanAndProcessTimeouts(this.feishuAdapter);
    if (result.reminded > 0 || result.timedOut > 0) {
      this.logger.log(
        `[delegation] 超时扫描：提醒 ${result.reminded} 条，判定超时 ${result.timedOut} 条`,
      );
    }
  }
}
