// 每日聚合简报生成任务 — PRD §4.12"每日聚合简报"（`NotificationRule
// .aggregationMode==='daily_digest'` 的触发事件，逐条缓冲后按收件人合并为
// 一条摘要发出）。
//
// 【重要区分，勿与 `.env DAILY_DIGEST_ENABLED`/`DAILY_DIGEST_CRON_HOUR`
// 混淆】：《架构》§7 登记的这两个变量描述为"知识库每日摘要任务"/"日报生成
// 触发小时（PRD §4.7）"，对应 `docs/06-任务拆分与任务卡.md` T45（`knowledge
// daily-digest 定时生成任务`）——那是知识库/SOP 文档摘要，与本文件实现的
// PRD §4.12"通知每日聚合简报"（把当天多条 `aggregationMode='daily_digest'`
// 的路由通知合并为一条，减少打扰）是两个不同的产品功能，只是中文命名相似。
// 本文件**不**读取这两个变量（避免张冠李戴地把 T45 的开关/小时配置套用到
// notification 模块），且《架构》§7 未给通知模块本身的聚合简报单独登记任何
// 触发小时变量——按开发原则第5条与既有先例（`privacy/retention-cleanup.cron.ts`
// 头部注释："为避免无凭据擅自新增未登记环境变量……选择固定
// `@Cron(CronExpression...)`"）处理：本文件同样固定选用每天凌晨 4 点（错开
// `RetentionCleanupCron`/知识库摘要常见的凌晨 3 点，减少同一时刻多个定时
// 任务扎堆的可能性），不新增 `.env` 变量。
//
// 触发装配现状（C-6 复核，2026-07-15 重新核实）：`NotificationModule` 已在
// `app.module.ts` 导入（`import { NotificationModule } ...`）并注册进
// `PERSISTENT_DOMAIN_MODULES`；持久化环境变量（`DATABASE_URL`/`REDIS_URL`）
// 配置齐全时该数组随 `ScheduleModule.forRoot()` 一起装配，本文件 `@Cron`
// 装饰器在真实运行时确实生效（非仅元数据）。`flushDueDigests()` 本身仍作为
// 独立可测试方法导出，`notification.spec.ts` 直接调用验证聚合逻辑，不依赖
// `@Cron` 触发时机（两种验证路径并存，非互斥）。
import { Injectable } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { DailyDigestBufferService } from "./daily-digest-buffer.service";
import { NotificationService } from "../notification.service";

@Injectable()
export class DailyDigestService {
  constructor(
    private readonly buffer: DailyDigestBufferService,
    private readonly notificationService: NotificationService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async handleCron(): Promise<void> {
    await this.flushDueDigests();
  }

  /**
   * 把缓冲区内全部待聚合内容按收件人分组拼接为一条摘要，经
   * `NotificationService.notify()`（`triggerEvent='daily_digest'`，14 个
   * 触发事件枚举值之一，走独立配置的 `NotificationRule`，非"无规则旁路"）
   * 发出。返回值供测试/调用方核对本次共对多少收件人发出了摘要。
   */
  async flushDueDigests(): Promise<string[]> {
    const snapshot = this.buffer.drain();
    const notifiedMemberIds: string[] = [];
    for (const [recipientMemberId, lines] of snapshot) {
      if (lines.length === 0) continue;
      await this.notificationService.notify({
        triggerEvent: "daily_digest",
        content: lines.join("\n"),
        recipientMemberIdsOverride: [recipientMemberId],
        forceImmediate: true,
      });
      notifiedMemberIds.push(recipientMemberId);
    }
    return notifiedMemberIds;
  }
}
