// `DailyDigestCron`（T45）— knowledge daily-digest 定时触发入口。
//
// 触发方式（对齐 `privacy/retention-cleanup.cron.ts` 既有 cron 先例）：用
// `@Cron` 元数据在每日 `DAILY_DIGEST_CRON_HOUR`（《架构》§7，默认 3 点，
// 服务器本地时区）触发 `handleCron()`，后者仅转调
// `DailyDigestService.generateForDate(new Date())`，不含任何业务逻辑
// （业务全在 service，时钟经 `generateForDate(now)` 参数可注入，测试直接调
// service 传固定 `now`、不装配 `ScheduleModule`，`@Cron` 元数据在未装配
// `ScheduleModule` 的单测中不产生调度副作用，同 `RetentionCleanupCron` 说明）。
//
// 为什么用动态 cron 字符串而非 `CronExpression.EVERY_DAY_AT_3AM` 常量：
// 《架构》§7 明确登记 `DAILY_DIGEST_CRON_HOUR` 为可配置小时（与
// retention-cleanup 未登记专属小时变量、故写死 3AM 常量的情况不同）。本 cron
// 有登记变量可依，因此在类声明期读取该变量拼出 `0 0 <hour> * * *` 表达式，
// 既遵守《架构》§7 的可配置约定，也不引入任何未登记的新环境变量（D12）。
import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { DailyDigestService } from "./daily-digest.service";

/**
 * 从 `DAILY_DIGEST_CRON_HOUR` 解析触发小时。
 * - 未设置/空 → 默认 3（《架构》§7 默认值）。
 * - 非法（非 0-23 整数）→ 回退默认 3 并打印警告（该 cron 配置保留自身的
 *   显式回退语义；与 fail-closed 的 `LLM_PROVIDER` 选择无关）。
 */
export function resolveDigestCronHour(rawValue: string | undefined): {
  hour: number;
  fellBack: boolean;
} {
  if (rawValue === undefined || rawValue === "") {
    return { hour: 3, fellBack: false };
  }
  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 23) {
    return { hour: 3, fellBack: true };
  }
  return { hour: parsed, fellBack: false };
}

/** 由触发小时拼出 6 段 cron 表达式（秒 分 时 日 月 周）：每天该小时 0 分 0 秒。 */
export function buildDigestCronExpression(hour: number): string {
  return `0 0 ${hour} * * *`;
}

const resolvedHour = resolveDigestCronHour(process.env.DAILY_DIGEST_CRON_HOUR);
const DIGEST_CRON_EXPRESSION = buildDigestCronExpression(resolvedHour.hour);

@Injectable()
export class DailyDigestCron {
  private readonly logger = new Logger(DailyDigestCron.name);

  constructor(private readonly dailyDigestService: DailyDigestService) {
    if (resolvedHour.fellBack) {
      this.logger.warn(
        `[daily-digest] DAILY_DIGEST_CRON_HOUR="${process.env.DAILY_DIGEST_CRON_HOUR}" ` +
          "非法（应为 0-23 整数），已回退默认 3 点触发",
      );
    }
  }

  /**
   * `@nestjs/schedule` 接线入口 — 仅在 `ScheduleModule` 被装配（真实
   * `AppModule` 持久化技术栈就绪时，见 `../../../app.module.ts`）且其
   * `ScheduleExplorer` 完成扫描后才会真正被调度；未装配 `ScheduleModule` 的
   * 单测中，本方法上的 `@Cron` 元数据不被读取，不产生任何副作用。业务逻辑与
   * 时钟注入全部在 `DailyDigestService.generateForDate(now)`，本方法不含逻辑。
   */
  @Cron(DIGEST_CRON_EXPRESSION)
  async handleCron(): Promise<void> {
    await this.dailyDigestService.generateForDate(new Date());
  }
}
