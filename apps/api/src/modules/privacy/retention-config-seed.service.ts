// `RetentionConfigSeedService` — `DataRetentionConfig` 首次种子值处理策略
// （TASM 任务交付内容第2条"补 DataRetentionConfig 种子默认值的处理策略"）。
//
// 决策：启动时 ensure（而非迁移内 `INSERT`），理由见
// `../migrations/1783043076330-create-privacy-tables.ts` 头部注释第6点：
// `../modules/privacy/entities/data-retention-config.entity.ts` 头部注释明确
// "`retentionDays` 初值来自 `.env DATA_RETENTION_DAYS_TIMETABLE`……首次 seed
// 落在后续接入 `app.module.ts` 的集成任务，`.env` 仅供首次 seed，不在运行期
// 被代码重复读取覆盖"——初值必须读取**部署时**的 `.env` 实际值，迁移文件一旦
// 提交即固定不变，无法感知每次部署的 `.env` 差异；本服务在应用每次启动时
// 检查，仅当 `dataCategory='timetable'` 行不存在时才插入一次，插入后不再
// 覆盖已存在的行（即使 `.env` 之后改了值），满足"首次 seed、后续以库内当前
// 值为准（后台可配置）"的语义。
//
// 范围限制（与迁移文件头部注释第6点一致的理由，此处不重复展开）：仅为
// `timetable` 类别 seed 默认行——这是《架构》§7 唯一登记了对应 `.env` 初值
// 变量（`DATA_RETENTION_DAYS_TIMETABLE`）的类别；`conversation_record`/
// `business_record_archive` 两类目前无任何文档给出明确初始 `retentionDays`
// 数值，按开发原则第5条"文档置信度原则"不凭猜测填入具体天数，留空由后台
// 管理员通过 `PATCH /privacy/retention-config/:dataCategory`（
// `privacy.service.ts` `updateRetentionConfig()` 已实现"不存在则创建"的
// upsert 语义）按需配置。待人工复核，已在任务交付报告"迁移审查记录"一节
// 登记为开放问题。
import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { DataRetentionConfig } from "./entities/data-retention-config.entity";

/** 《架构》§7 `DATA_RETENTION_DAYS_TIMETABLE` 默认值兜底（`.env.example` 同值），
 *  仅当环境变量缺失/非法时使用，不静默使用 0 或负数。 */
export const FALLBACK_TIMETABLE_RETENTION_DAYS = 90;

@Injectable()
export class RetentionConfigSeedService implements OnModuleInit {
  private readonly logger = new Logger(RetentionConfigSeedService.name);

  constructor(
    @InjectRepository(DataRetentionConfig)
    private readonly retentionConfigRepo: Repository<DataRetentionConfig>,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.ensureTimetableDefault();
  }

  /** 独立导出为公开方法，便于测试直接调用，行为与 `onModuleInit` 完全一致。 */
  async ensureTimetableDefault(): Promise<void> {
    const existing = await this.retentionConfigRepo.findOne({
      where: { dataCategory: "timetable" },
    });
    if (existing) {
      return;
    }

    const envValue = Number(process.env.DATA_RETENTION_DAYS_TIMETABLE);
    const retentionDays =
      Number.isFinite(envValue) && envValue > 0
        ? envValue
        : FALLBACK_TIMETABLE_RETENTION_DAYS;

    const row = this.retentionConfigRepo.create({
      dataCategory: "timetable",
      retentionDays,
      cleanupAction: "anonymize",
    });
    await this.retentionConfigRepo.save(row);
    this.logger.log(
      `[privacy] 首次启动，已 seed DataRetentionConfig(timetable) retentionDays=${retentionDays}`,
    );
  }
}
