// `RetentionCleanupCron` — 离队数据清理定时任务，《数据模型》§18 + PRD §4.14
// "留存与离队处理"。
//
// 红线核对（《任务卡》T04 禁止触碰清单第5条，逐字）："离队清理定时任务执行
// 前必须校验目标成员 `Member.status='departed'` 已持续超过对应
// `DataRetentionConfig.retentionDays` 等待期，且必须在同一事务内写入一条
// `AuditLog`（`actionType='config_change'`）记录本次清理范围，缺失审计
// 记录判定为违反《方法论》'证据绑定'要求"——本文件用
// `memberRepo.manager.transaction()` 把"删除/归档"与
// `privacyService.recordAuditLog()` 收敛进同一个事务回调，任一步失败整体
// 回滚，不会出现"数据已清但审计没写成"的中间态。
//
// 触发方式（TASM 任务接线，`PrivacyModule` 正式接入 `app.module.ts` 时补齐，
// 见 `docs/00-总纲.md` T04 行"转办→TASM"备注第②条）：新增 `handleCron()`
// 方法，仅用 `@Cron(CronExpression.EVERY_DAY_AT_3AM)` 转调既有 `execute()`，
// 不改动 `execute()` 本身任何逻辑/签名，既有 `privacy.spec.ts`/
// `privacy-guard.spec.ts` 两处测试直接 `providers: [RetentionCleanupCron]`
// 装配（未引入 `ScheduleModule`）时，`@Cron` 仅是一段元数据标注，未被
// `ScheduleModule` 的 `ScheduleExplorer`（`onApplicationBootstrap` 阶段
// 扫描）读取即不产生任何调度副作用，不影响既有测试。固定选用每天凌晨 3 点
// （`CronExpression.EVERY_DAY_AT_3AM`），未新增 `.env` 配置项——《架构》§7
// 未登记本 cron 专属的小时配置变量，本文件头部注释本就明确"用
// `@Cron(CronExpression...)` 或读取一个新登记的 `.env` 小时配置项……二选一
// 即可"，为避免无凭据擅自新增未登记环境变量（`docs/00-总纲.md` D12"禁止
// 代码中出现本表未登记的环境变量名"），选择前者。
//
// 已知范围限制（交付报告"关键决定"一节）：《数据模型》§18"时效性数据"一行
// 同时列出 `TimetableSlot`/`TimetableSubmission`（本文件已实现真实清理）与
// `ConversationSession`/`ConversationMessage`（尚未落地，依赖本任务范围之外
// 的后续任务）。本 cron 只处理前者；`conversation_record`
// 类别的 `DataRetentionConfig` 可以照常配置与读取，但本文件不产生任何针对
// 该类别的清理动作（没有实体可清理），待 `ConversationMessage` 落地的任务
// 补充对应清理分支，不需要改动本文件已有逻辑与测试。
import { Injectable } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { Member } from "../org/entities/member.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { DataRetentionConfig } from "./entities/data-retention-config.entity";
import { PrivacyService } from "./privacy.service";

/**
 * 自动化清理动作没有自然意义上的人类"操作发起人"（《数据模型》§14.1
 * `actorMemberId` 必填但语义是"操作/访问发起人"）；本任务按约定写入固定
 * 占位 uuid 代表"系统/定时任务"，已在 `entities/audit-log.entity.ts` 头部
 * 注释与交付报告"关键决定"一节登记为待人工复核的开放问题，非本任务自行
 * 拍板的最终方案。
 */
export const SYSTEM_ACTOR_MEMBER_ID = "00000000-0000-0000-0000-000000000000";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function daysBetween(from: Date, to: Date): number {
  return Math.floor((to.getTime() - from.getTime()) / MS_PER_DAY);
}

export interface RetentionCleanupSummary {
  /** 本轮实际执行了清理/归档动作的成员 id */
  processedMemberIds: string[];
  /** 已离队但等待期未满、本轮未执行任何动作的成员 id（判据要求的"不得执行"分支） */
  skippedMemberIds: string[];
  timetableSlotsDeleted: number;
  timetableSubmissionsDeleted: number;
  membersArchived: number;
  auditLogIds: string[];
}

@Injectable()
export class RetentionCleanupCron {
  // 说明：清理动作必须与审计写入同一事务，因此实际的
  // `TimetableSlot`/`TimetableSubmission`/`Member` 仓储都通过
  // `this.memberRepo.manager.transaction()` 回调拿到的 `manager` 现取
  // （`manager.getRepository(Entity)`），不在构造函数单独注入这两个仓储
  // （注入了也不会在事务外使用，属未使用依赖）。
  constructor(
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(DataRetentionConfig)
    private readonly retentionConfigRepo: Repository<DataRetentionConfig>,
    private readonly privacyService: PrivacyService,
  ) {}

  /**
   * `@nestjs/schedule` 接线入口 — 仅在 `ScheduleModule` 被装配（真实
   * `AppModule` 持久化技术栈已就绪时，见 `../../app.module.ts`）且其
   * `ScheduleExplorer` 完成 `onApplicationBootstrap` 扫描后才会被真正调度；
   * 未装配 `ScheduleModule` 的既有单测（`privacy.spec.ts`/
   * `privacy-guard.spec.ts`）中，本方法上的 `@Cron` 元数据不会被读取，不产生
   * 任何副作用，`execute()` 本体逻辑/签名不变。
   */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async handleCron(): Promise<void> {
    await this.execute();
  }

  async execute(now: Date = new Date()): Promise<RetentionCleanupSummary> {
    const summary: RetentionCleanupSummary = {
      processedMemberIds: [],
      skippedMemberIds: [],
      timetableSlotsDeleted: 0,
      timetableSubmissionsDeleted: 0,
      membersArchived: 0,
      auditLogIds: [],
    };

    const configs = await this.retentionConfigRepo.find();
    const timetableConfig = configs.find((c) => c.dataCategory === "timetable");
    const archiveConfig = configs.find(
      (c) => c.dataCategory === "business_record_archive",
    );

    const departedMembers = await this.memberRepo.find({
      where: { status: "departed" },
    });

    for (const member of departedMembers) {
      // 防御性：`departedAt` 理论上在迁移至 `departed` 时必填，缺失说明上游
      // 数据不完整，跳过而非猜测一个时间基准（《数据模型》§18 判据："以此为
      // 时间基准"，基准缺失时不得执行清理）。
      if (!member.departedAt) {
        summary.skippedMemberIds.push(member.id);
        continue;
      }

      const waitedDays = daysBetween(member.departedAt, now);
      const timetableEligible =
        timetableConfig !== undefined && waitedDays >= timetableConfig.retentionDays;
      const archiveEligible =
        archiveConfig !== undefined &&
        waitedDays >= archiveConfig.retentionDays &&
        !member.retentionArchivedAt;

      if (!timetableEligible && !archiveEligible) {
        summary.skippedMemberIds.push(member.id);
        continue;
      }

      await this.memberRepo.manager.transaction(async (manager) => {
        let slotsDeleted = 0;
        let submissionsDeleted = 0;

        if (timetableEligible) {
          const slotResult = await manager
            .getRepository(TimetableSlot)
            .delete({ memberId: member.id });
          slotsDeleted = slotResult.affected ?? 0;

          const submissionResult = await manager
            .getRepository(TimetableSubmission)
            .delete({ memberId: member.id });
          submissionsDeleted = submissionResult.affected ?? 0;
        }

        if (archiveEligible) {
          await manager
            .getRepository(Member)
            .update({ id: member.id }, { retentionArchivedAt: now });
        }

        const scopeParts: string[] = [];
        if (timetableEligible) {
          scopeParts.push(
            `timetable(slots=${slotsDeleted},submissions=${submissionsDeleted})`,
          );
        }
        if (archiveEligible) {
          scopeParts.push("business_record_archive(retentionArchivedAt)");
        }

        const auditRow = await this.privacyService.recordAuditLog(
          {
            actorMemberId: SYSTEM_ACTOR_MEMBER_ID,
            actionType: "config_change",
            targetEntityType: "Member",
            targetEntityId: member.id,
            targetMemberId: member.id,
            justification: `离队数据清理定时任务：${scopeParts.join("; ")}`,
          },
          manager,
        );

        summary.timetableSlotsDeleted += slotsDeleted;
        summary.timetableSubmissionsDeleted += submissionsDeleted;
        if (archiveEligible) summary.membersArchived += 1;
        summary.processedMemberIds.push(member.id);
        summary.auditLogIds.push(auditRow.id);
      });
    }

    return summary;
  }
}
