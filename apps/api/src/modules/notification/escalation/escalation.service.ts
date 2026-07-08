// 超时升级 — 3 小时任务响应超时 / 48 小时创意视频双审超时（PRD §4.12/§8，
// 《数据模型》§11.3，《架构》§3.6 `escalation/` 目录）。
//
// 【T13 回填范围说明，详见交付报告"关键决定"一节】：《任务卡》T34 step4 要求
// 回填 T13 遗留的授权桩记录标记（`ApprovalRecord` 48 小时超时升级桩
// 实现）。侦察确认：截至本任务分支点（`dev@4b0b271`），T13（`ApprovalRecord`
// 审批横切）仍在独立 worktree（`wt/t13`）进行中、尚未合并入 `dev`，本任务
// worktree 基于 `dev@4b0b271` 创建，代码库中不存在任何 `approval/` 模块或该
// 字面标记（已核实为空），故该标记客观上无法在本次改动中被"消除"。所幸
// 《数据模型》§11.3 `EscalationRecord` 字段表本身把 `sourceTaskId` 设计为
// `LINK → Task`（而非 `LINK → ApprovalRecord`），48 小时双审超时判定的真实
// 依据是 `Task.status` 停留在 `pending_review` 的时长（配合
// `TaskType.deliveryReviewMode==='department_head_and_instructor_dual'`
// 判定"需要双审"），与 `ApprovalRecord` 实体是否存在无关——本文件按此口径
// 实现了完整、可独立验证的 48 小时扫描能力
// （`scanCreativeVideoDualReviewTimeouts()`），不依赖 `ApprovalRecord`。T13
// 落地并合并后，其"审批 48 小时超时"场景只需调用本文件已导出的
// `checkAndEscalate()` 通用原语即可完成真正的收口对接，无需改动本文件；届时
// 由触碰 `approval/` 模块的后续任务（或合并 leader）负责补一处调用点并消除
// 任务卡登记的标记，本任务已尽力把该收口点前置建好。
//
// 【fin6 对接已完成】T13/T34 合并入 dev@9b20953 后，`../../approval/approval.service.ts`
// `scanOverdueCreativeVideoReviews()` 已接入本文件的 `checkAndEscalate()`
// 通用原语（真实写入 `EscalationRecord` 并经 `notify()` 派发通知），历史
// 遗留的授权桩记录标记已在 `approval/` 域全部消除，见
// `../../approval/approval-escalation.event.ts` 头部注释"fin6 对接收口"。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { EscalationRecord, EscalationSourceType } from "../entities/escalation-record.entity";
import { Task } from "../../task/entities/task.entity";
import { TaskType } from "../../task/entities/task-type.entity";
import { NotificationService } from "../notification.service";
import type { NotificationTriggerEvent } from "../entities/notification-rule.entity";

/**
 * `EscalationSourceType` → 复用哪个既有 `NotificationRule.triggerEvent`
 * 发送升级通知的映射（《数据模型》§11.2"必填"`ruleId`——`NotificationRecord`
 * 要求关联一条 `NotificationRule`，而 `EscalationRecord` 本身不含 `ruleId`
 * 字段，二者是两条独立记录；升级消息的实际投递复用规则引擎既有机制，而非
 * 另开一条"无规则"的旁路发送通道，理由见交付报告"关键决定"一节）：
 *   - `task_response_timeout`（3h，任务指派/审批等关键动作未响应）复用
 *     `task_overdue`（PRD §4.12 触发场景清单把"临期/逾期"与本升级场景相邻
 *     并列描述）。
 *   - `creative_video_dual_review_timeout`（48h，双审超时）复用
 *     `task_review`（语义同属"审核"场景）。
 * 对应 `NotificationRule` 必须已配置（`aggregationMode` 建议 `realtime`、
 * `channelsInOrder` 含 `sms` 以体现 PRD"先站内/IM提醒，超时后叠加短信"），
 * 未配置时 `notify()` 会显式报错而非静默丢弃升级通知。
 */
const ESCALATION_TRIGGER_EVENT_MAP: Record<EscalationSourceType, NotificationTriggerEvent> = {
  task_response_timeout: "task_overdue",
  creative_video_dual_review_timeout: "task_review",
};

export interface CheckAndEscalateParams {
  sourceType: EscalationSourceType;
  sourceTaskId: string;
  /** 计时起点（如任务派发时间、任务进入 `pending_review` 的时间）。 */
  referenceAt: Date;
  escalatedToMemberId: string;
  now?: Date;
}

@Injectable()
export class EscalationService {
  constructor(
    @InjectRepository(EscalationRecord)
    private readonly escalationRepo: Repository<EscalationRecord>,
    @InjectRepository(Task)
    private readonly taskRepo: Repository<Task>,
    @InjectRepository(TaskType)
    private readonly taskTypeRepo: Repository<TaskType>,
    private readonly notificationService: NotificationService,
  ) {}

  async listEscalations(): Promise<EscalationRecord[]> {
    return this.escalationRepo.find({ order: { triggeredAt: "DESC" } });
  }

  private getThresholdHours(sourceType: EscalationSourceType): number {
    const envName =
      sourceType === "task_response_timeout"
        ? "NOTIFICATION_ESCALATION_HOURS"
        : "CREATIVE_VIDEO_REVIEW_TIMEOUT_HOURS";
    const raw = process.env[envName];
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
    // 《架构》§7 默认值兜底：3 / 48。
    return sourceType === "task_response_timeout" ? 3 : 48;
  }

  /**
   * 通用超时升级原语——给定一个"计时起点"，超过阈值且尚未为同一
   * `(sourceTaskId, sourceType)` 生成过升级记录时，创建 `EscalationRecord`
   * 并经 `NotificationService.notify()`（`notify()` 唯一入口，
   * `forceImmediate: true` 无视免打扰——升级通知本身就是"已经拖太久"的
   * 场景，不应被免打扰规则进一步延后）派发一条真实通知。
   *
   * 幂等：同一来源重复调用（如定时扫描每次都命中同一条超时任务）不会重复
   * 生成记录/重复发送。
   */
  async checkAndEscalate(params: CheckAndEscalateParams): Promise<EscalationRecord | null> {
    const now = params.now ?? new Date();
    const thresholdHours = this.getThresholdHours(params.sourceType);
    const elapsedHours =
      (now.getTime() - params.referenceAt.getTime()) / (1000 * 60 * 60);
    if (elapsedHours < thresholdHours) return null;

    const existing = await this.escalationRepo.findOne({
      where: { sourceTaskId: params.sourceTaskId, sourceType: params.sourceType },
    });
    if (existing) return existing;

    const record = this.escalationRepo.create({
      sourceType: params.sourceType,
      sourceTaskId: params.sourceTaskId,
      thresholdHours,
      triggeredAt: now,
      escalatedToMemberId: params.escalatedToMemberId,
    });
    const saved = await this.escalationRepo.save(record);

    await this.notificationService.notify({
      triggerEvent: ESCALATION_TRIGGER_EVENT_MAP[params.sourceType],
      content: this.buildEscalationContent(params.sourceType, params.sourceTaskId, thresholdHours),
      recipientMemberIdsOverride: [params.escalatedToMemberId],
      forceImmediate: true,
    });

    return saved;
  }

  private buildEscalationContent(
    sourceType: EscalationSourceType,
    sourceTaskId: string,
    thresholdHours: number,
  ): string {
    if (sourceType === "task_response_timeout") {
      return `任务 ${sourceTaskId} 已超过 ${thresholdHours} 小时未响应，请尽快跟进处理。`;
    }
    return `任务 ${sourceTaskId} 的创意视频双审已超过 ${thresholdHours} 小时未完成，请协助跟进（指导老师不可用时可由主席代审，PRD §4.2.1）。`;
  }

  /**
   * 扫描处于 `pending_review` 且任务类型要求双审
   * （`TaskType.deliveryReviewMode==='department_head_and_instructor_dual'`）
   * 超过 48 小时（`.env CREATIVE_VIDEO_REVIEW_TIMEOUT_HOURS`）的任务，逐条
   * `checkAndEscalate()`。参照时间点取 `Task.updatedAt`（任务当前仍停留在
   * `pending_review`，其 `updatedAt` 即最近一次状态迁移时间，对齐
   * `task-state-machine.ts` 的唯一写入约定）。
   *
   * `escalatedToMemberId` 由调用方提供（本方法不负责"谁是主席/指导老师"的
   * 组织架构解析，避免 `notification/` 反向依赖 `org/` 的角色查询细节超出
   * 必要范围——规则引擎的角色解析已在 `rules-engine/` 覆盖一般场景，本处
   * 升级场景的收件人在 PRD 中是固定语义"主席跟进"，由调用方在集成时传入
   * 具体成员 id）。
   */
  async scanCreativeVideoDualReviewTimeouts(
    escalatedToMemberId: string,
    now: Date = new Date(),
  ): Promise<EscalationRecord[]> {
    const dualReviewTypes = await this.taskTypeRepo.find({
      where: { deliveryReviewMode: "department_head_and_instructor_dual" },
    });
    if (dualReviewTypes.length === 0) return [];
    const dualReviewTypeIds = new Set(dualReviewTypes.map((t) => t.id));

    const pendingReviewTasks = await this.taskRepo.find({
      where: { status: "pending_review" },
    });

    const results: EscalationRecord[] = [];
    for (const task of pendingReviewTasks) {
      if (!dualReviewTypeIds.has(task.taskTypeId)) continue;
      const result = await this.checkAndEscalate({
        sourceType: "creative_video_dual_review_timeout",
        sourceTaskId: task.id,
        referenceAt: task.updatedAt,
        escalatedToMemberId,
        now,
      });
      if (result) results.push(result);
    }
    return results;
  }
}
