// `approval/` 模块核心业务逻辑 — 《数据模型》§13 审批域通用横切服务。
//
// 设计决定（交付报告"关键决定"一节详述）：本仓库目前落地的全部审批动作
// （立项审批部长决定、公差/创意视频交付审核、《接口》§3.5/§3.11 设备借用与
// 招新审批端点的文档措辞"写 ApprovalRecord(decision='approved'/...)"）都是
// "审批人做出决定的同一时刻才产生这条记录"，不存在"先创建一条 pending
// 记录、之后再被另一次调用改写决定"的两阶段流程。因此 `create()`
// 是本服务唯一的写入口——不提供分离的"创建 pending 记录"与"later decide"
// 两个方法，避免制造当前任何调用方都用不到的推测性接口（《行为纪律》第3节
// "最简代码原则"）。若未来 T18（设备）/招新任务确有"先建申请、后由不同人
// 决策"的真实两阶段需求，届时再回到本文件按需扩展，不在本任务预先猜测实现。
//
// 角色鉴权边界（职责分工，避免本服务膨胀成万能鉴权层）：本服务只负责
// `ApprovalRecord` 自身的结构性校验（reviewRound/decision/comment/
// isChairDeputyForInstructor 是否符合 §13.1/§13.1.1 状态机），"谁有资格
// 提交某个 reviewRound 的审批"这一判断，除 `task_self_creation`"审批人
// 严格限定部长本人"这条 PRD §4.2.1 明文红线（trap-4，见
// `assertTaskSelfCreationApproverIsStrictDepartmentHead()`，本服务对此显式
// 兜底，不容调用方遗漏）外，其余角色判定留给各自调用方（如
// `../task/task.service.ts` 已有 `isDHPlus()`/`getLedProjectIds()` 等完整
// 角色上下文，重复实现一份等价逻辑到本服务反而制造重复真相源）。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, Repository } from "typeorm";
import {
  ApprovalDecision,
  ApprovalRecord,
  ApprovalReviewRound,
  ApprovalSubjectType,
} from "./entities/approval-record.entity";
import {
  assertChairDeputyFlagLegal,
  assertCommentRequiredForDecision,
  assertDecisionLegalForSubjectType,
  assertReviewRoundLegalForSubjectType,
} from "./approval-state-machine";
import {
  ApprovalEscalationEvent,
  CREATIVE_VIDEO_DUAL_REVIEW_ESCALATION_HOURS,
  MissingCreativeVideoReviewRound,
} from "./approval-escalation.event";
import { RoleCode } from "../auth/role-code.util";
import { EscalationService } from "../notification/escalation/escalation.service";

const CREATIVE_VIDEO_FINAL_ROUNDS: readonly MissingCreativeVideoReviewRound[] = [
  "final_by_department_head",
  "final_by_instructor_or_chair_deputy",
];

export interface CreateApprovalInput {
  subjectType: ApprovalSubjectType;
  subjectId: string;
  reviewRound: ApprovalReviewRound;
  approverMemberId: string;
  decision: ApprovalDecision;
  comment?: string | null;
  isChairDeputyForInstructor?: boolean;
  /**
   * 仅 `subjectType==='task_self_creation'` 时校验：调用方必须传入审批人
   * **当前从数据库计算出的真实角色代码**（严禁由客户端请求体直接提供，
   * 避免角色伪造）——trap-4 红线"审批人严格限定部长本人"由本服务兜底
   * 强制检查，不信任调用方"应该已经检查过了"。未传入（`undefined`）时按
   * 空数组处理，即"fail closed"：默认拒绝，倒逼调用方显式提供。
   */
  approverRoleCodes?: readonly RoleCode[];
}

export class ApprovalStrictApproverViolationError extends Error {
  constructor() {
    super(
      "立项审批（task_self_creation）审批人严格限定部长本人，指导老师/主席不得代审（PRD §4.2.1，此代审规则仅适用于交付终审环节）",
    );
    this.name = "ApprovalStrictApproverViolationError";
  }
}

@Injectable()
export class ApprovalService {
  constructor(
    @InjectRepository(ApprovalRecord)
    private readonly approvalRecordRepo: Repository<ApprovalRecord>,
    // fin6 对接：真实升级记录落库经 `EscalationService.checkAndEscalate()`
    // 通用原语（见 `../notification/escalation/escalation.service.ts` 头部
    // 注释），不在本服务重新实现一套幂等/阈值判定。
    private readonly escalationService: EscalationService,
  ) {}

  /**
   * 将同一套审批规则绑定到调用方已经开启的事务。
   *
   * 服务实例本身保持不可变，避免并发请求之间互相覆盖 Repository；同步引擎
   * 只负责提供 EntityManager，审批校验与写入仍走本服务唯一实现。
   */
  withEntityManager(manager: EntityManager): ApprovalService {
    return new ApprovalService(manager.getRepository(ApprovalRecord), this.escalationService);
  }

  /**
   * 唯一写入口——创建即决策（见文件头注释）。校验顺序：`reviewRound` 与
   * `subjectType` 是否匹配 → `decision` 是否为该 `subjectType` 合法取值 →
   * `comment` 是否按 `decision` 满足必填 → `isChairDeputyForInstructor`
   * 是否合法 → trap-4 强制兜底。任一校验失败均抛出
   * `../approval-state-machine.ts` 或本文件定义的领域异常（非
   * `HttpException`，转译职责在调用方，同 `../task/task-state-machine.ts`
   * `transition()` 的既有设计）。
   */
  async create(input: CreateApprovalInput): Promise<ApprovalRecord> {
    assertReviewRoundLegalForSubjectType(input.subjectType, input.reviewRound);
    assertDecisionLegalForSubjectType(input.subjectType, input.decision);
    assertCommentRequiredForDecision(input.decision, input.comment);
    assertChairDeputyFlagLegal(input.reviewRound, input.isChairDeputyForInstructor ?? false);
    this.assertTaskSelfCreationApproverIsStrictDepartmentHead(input);

    return this.approvalRecordRepo.save(
      this.approvalRecordRepo.create({
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        reviewRound: input.reviewRound,
        approverMemberId: input.approverMemberId,
        isChairDeputyForInstructor: input.isChairDeputyForInstructor ?? false,
        decision: input.decision,
        comment: input.comment ?? null,
        decidedAt: input.decision === "pending" ? null : new Date(),
      }),
    );
  }

  /** trap-4 兜底：`task_self_creation` 的审批人必须严格是部长本人（角色代码 `DH`，不含 `IC`）。 */
  private assertTaskSelfCreationApproverIsStrictDepartmentHead(input: CreateApprovalInput): void {
    if (input.subjectType !== "task_self_creation") return;
    if (input.decision === "pending") return;
    const roleCodes = input.approverRoleCodes ?? [];
    if (!roleCodes.includes("DH")) {
      throw new ApprovalStrictApproverViolationError();
    }
  }

  /**
   * @param since 选填时间下界（含）——只统计 `createdAt >= since` 的记录。
   *   供调用方（如 `../task/task.service.ts` `reviewTask()`）把查询收窄到
   *   "本轮审核周期"，避免返工重新提交后被上一轮周期的陈旧 `ApprovalRecord`
   *   误判为"已审过"（交付报告"开放问题"一节）。不传则返回全部历史记录
   *   （如 `GET /approvals` 展示完整审批历史时的用法）。
   */
  async findBySubject(
    subjectType: ApprovalSubjectType,
    subjectId: string,
    since?: Date,
  ): Promise<ApprovalRecord[]> {
    const records = await this.approvalRecordRepo.find({ where: { subjectType, subjectId } });
    const scoped = since ? records.filter((r) => r.createdAt.getTime() >= since.getTime()) : records;
    return scoped.slice().sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  /**
   * 创意视频交付双审是否齐全——《数据模型》§13.1.1 判据："`final_by_
   * department_head` + `final_by_instructor_or_chair_deputy` 两条独立记录都
   * 需 `approved`"。只过一项时返回 `false`，调用方据此保持
   * `Task.status='pending_review'` 不误判 `completed`（红线，《任务卡》
   * T13"禁止触碰清单"第 2 条）。`since` 语义见 `findBySubject()`。
   */
  async evaluateCreativeVideoDualReviewCompletion(taskId: string, since?: Date): Promise<boolean> {
    const missing = await this.getMissingCreativeVideoReviewRounds(taskId, since);
    return missing.length === 0;
  }

  /** 创意视频双审中尚未 `approved` 的轮次集合（用于升级事件与完整性判定复用同一份查询）。`since` 语义见 `findBySubject()`。 */
  async getMissingCreativeVideoReviewRounds(
    taskId: string,
    since?: Date,
  ): Promise<MissingCreativeVideoReviewRound[]> {
    const records = await this.findBySubject("creative_video_dual_review", taskId, since);
    const approvedRounds = new Set(
      records.filter((r) => r.decision === "approved").map((r) => r.reviewRound),
    );
    return CREATIVE_VIDEO_FINAL_ROUNDS.filter((round) => !approvedRounds.has(round));
  }

  /**
   * 48 小时超时升级扫描（PRD §4.2.1/§4.2.10）——`ApprovalEscalationEvent`
   * 头部注释已详述本方法"不查库找候选、由调用方提供候选"的设计边界。
   * 候选任务双审已齐全的一律跳过（不产生误报升级）。
   *
   * fin6 对接：每条真正超时且双审未齐全的候选，除返回可断言的
   * `ApprovalEscalationEvent`外，还会调用
   * `EscalationService.checkAndEscalate()` 真实写入 `EscalationRecord` 并
   * 派发通知（`sourceType='creative_video_dual_review_timeout'`，
   * `referenceAt` 取候选的 `enteredPendingReviewAt`，与
   * `EscalationRecord.thresholdHours`/`triggeredAt` 判据口径一致）。该调用
   * 本身具备幂等性（`checkAndEscalate()` 内部按 `(sourceTaskId, sourceType)`
   * 去重），重复扫描同一超时任务不会重复生成记录/重复发送通知。
   *
   * `escalatedToMemberId` 由调用方在候选中提供——同
   * `EscalationService.scanCreativeVideoDualReviewTimeouts()` 的既有设计
   * 边界，"谁是主席"的组织架构解析不下沉到本服务。
   */
  async scanOverdueCreativeVideoReviews(
    candidates: readonly {
      taskId: string;
      enteredPendingReviewAt: Date;
      escalatedToMemberId: string;
    }[],
    now: Date = new Date(),
  ): Promise<ApprovalEscalationEvent[]> {
    const events: ApprovalEscalationEvent[] = [];
    for (const candidate of candidates) {
      const hoursElapsed =
        (now.getTime() - candidate.enteredPendingReviewAt.getTime()) / (60 * 60 * 1000);
      if (hoursElapsed < CREATIVE_VIDEO_DUAL_REVIEW_ESCALATION_HOURS) continue;

      const missing = await this.getMissingCreativeVideoReviewRounds(candidate.taskId);
      if (missing.length === 0) continue;

      await this.escalationService.checkAndEscalate({
        sourceType: "creative_video_dual_review_timeout",
        sourceTaskId: candidate.taskId,
        referenceAt: candidate.enteredPendingReviewAt,
        escalatedToMemberId: candidate.escalatedToMemberId,
        now,
      });

      events.push(
        new ApprovalEscalationEvent(
          candidate.taskId,
          candidate.taskId,
          missing,
          candidate.enteredPendingReviewAt,
          now,
        ),
      );
    }
    return events;
  }
}
