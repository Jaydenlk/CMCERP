// `DelegationService` — 委托记录 repository/service 骨架（《任务卡》T48a
// 范围：仅建地基，供 T48b 编排层（发起/外呼/收集/解析/回报/超时/落地）复用；
// 本文件不实现 §3.3 编排业务逻辑，只暴露"创建/查询/状态迁移"三类原语，
// 同 `task-state-machine.ts` 与其调用方 `TaskService` 的分工方式一致——
// 状态机本身（`delegation-state-machine.ts`）是纯函数，本服务负责把它接入
// 真实 Repository 持久化，是"状态写入的唯一合规入口"（不给 T48b 越过本服务
// 直接 `delegationRepo.update({ status })` 绕过状态机守卫的捷径）。
//
// 时钟可注入：`scanTimedOutTargets()` 显式接收 `now` 参数（默认
// `new Date()`），不在内部裸调用真实墙钟多次，测试可注入固定边界，同
// `EscalationService.scanCreativeVideoDualReviewTimeouts()` 既有手法。
import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import {
  Delegation,
  DelegationIntentCategory,
  DelegationStatus,
} from "./entities/delegation.entity";
import {
  DelegationTransitionContext,
  isTimedOut,
  toDelegationSnapshot,
  transition,
} from "./delegation-state-machine";

export interface CreateDelegationParams {
  initiatorMemberId: string;
  targetMemberId?: string | null;
  purposeText: string;
  intentCategory: DelegationIntentCategory;
  initiatorSessionId: string;
  targetSessionId?: string | null;
  timeoutAt: Date;
}

@Injectable()
export class DelegationService {
  constructor(
    @InjectRepository(Delegation)
    private readonly delegationRepo: Repository<Delegation>,
  ) {}

  /**
   * 新建委托记录，初始 `status='initiated'`。显式赋值（不依赖实体列
   * `default: 'initiated'` 由数据库/ORM 隐式填充）——测试用的
   * `makeFakeRepo<T>()` 内存替身不模拟 TypeORM 默认值机制，与
   * `task-state-machine.ts` 调用方"唯一状态写入入口"精神一致：状态初值
   * 也应由应用层显式决定，不隐式依赖列默认值。
   */
  async create(params: CreateDelegationParams): Promise<Delegation> {
    const entity = this.delegationRepo.create({
      initiatorMemberId: params.initiatorMemberId,
      targetMemberId: params.targetMemberId ?? null,
      purposeText: params.purposeText,
      intentCategory: params.intentCategory,
      status: "initiated",
      initiatorSessionId: params.initiatorSessionId,
      targetSessionId: params.targetSessionId ?? null,
      collectedContext: null,
      outcomeActionLogId: null,
      timeoutAt: params.timeoutAt,
      remindedAt: null,
    });
    return this.delegationRepo.save(entity);
  }

  async findById(id: string): Promise<Delegation> {
    const found = await this.delegationRepo.findOne({ where: { id } });
    if (!found) {
      throw new NotFoundException(`Delegation ${id} 不存在`);
    }
    return found;
  }

  /** 目标 A 所在的 active 委托查询（`targetSessionId` 会话路由用，docs/09 §3.4）。 */
  async findActiveByTargetSessionId(targetSessionId: string): Promise<Delegation | null> {
    const activeStatuses: DelegationStatus[] = ["contacting_target"];
    return this.delegationRepo.findOne({
      where: { targetSessionId, status: activeStatuses[0] },
    });
  }

  /**
   * 唯一状态写入入口——内部调用 `delegation-state-machine.transition()`
   * 校验合法性，校验通过后持久化。非法迁移会抛出
   * `IllegalDelegationStatusTransitionError`（调用方/Controller 层负责转译）。
   */
  async transitionStatus(
    id: string,
    toStatus: DelegationStatus,
    context: DelegationTransitionContext = {},
  ): Promise<Delegation> {
    const current = await this.findById(id);
    const result = transition(toDelegationSnapshot(current), toStatus, context);

    current.status = result.delegation.status;
    current.remindedAt = result.delegation.remindedAt;
    current.outcomeActionLogId = result.delegation.outcomeActionLogId;

    return this.delegationRepo.save(current);
  }

  // -------------------------------------------------------------------
  // T48b 新增原语（编排层需要的非状态字段写入）——`transitionStatus()`
  // 仍是 status/remindedAt/outcomeActionLogId 三个状态机相关字段的唯一写入
  // 入口（不改动），以下三个方法只写状态机以外的字段（targetSessionId/
  // collectedContext/timeoutAt），职责边界清晰分离，同一原则：调用方
  // （`DelegationOrchestratorService`）不越权直接注入 `Repository<Delegation>`
  // 绕过本 service。
  // -------------------------------------------------------------------

  /** 回填 `targetSessionId`（docs/09 §3.1，外呼成功后"建 A 的 targetSession"）。 */
  async linkTargetSession(id: string, targetSessionId: string): Promise<Delegation> {
    const current = await this.findById(id);
    current.targetSessionId = targetSessionId;
    return this.delegationRepo.save(current);
  }

  /** 写入 A 多轮回应的结构化归纳（docs/09 §3.1 `collectedContext`，GLM 解析结果）。 */
  async setCollectedContext(
    id: string,
    context: Record<string, unknown>,
  ): Promise<Delegation> {
    const current = await this.findById(id);
    current.collectedContext = context;
    return this.delegationRepo.save(current);
  }

  /** 改期/换人后重置 `timeoutAt`（docs/09 §3.3 步骤④[改期]分支"带新要求回第2步重问 A"）。 */
  async resetTimeout(id: string, timeoutAt: Date): Promise<Delegation> {
    const current = await this.findById(id);
    current.timeoutAt = timeoutAt;
    return this.delegationRepo.save(current);
  }

  /**
   * 超时扫描原语（T48b cron 消费入口）：找出 `status='contacting_target'`
   * 且 `timeoutAt` 已到期的委托记录，按 `remindedAt` 是否已置区分"待提醒"与
   * "待判定超时"两批，供调用方分别驱动 `contacting_target` 自环提醒弧/
   * `timed_out` 终态弧。本方法本身不写状态（保持只读查询职责单一），调用方
   * 拿到列表后逐条调用 `transitionStatus()`。
   */
  async scanTimedOutTargets(
    now: Date = new Date(),
  ): Promise<{ pendingReminder: Delegation[]; pendingTimeout: Delegation[] }> {
    const candidates = await this.delegationRepo.find({
      where: { status: "contacting_target" },
    });

    const pendingReminder: Delegation[] = [];
    const pendingTimeout: Delegation[] = [];
    for (const candidate of candidates) {
      if (!isTimedOut(candidate.timeoutAt, now)) continue;
      if (candidate.remindedAt) {
        pendingTimeout.push(candidate);
      } else {
        pendingReminder.push(candidate);
      }
    }
    return { pendingReminder, pendingTimeout };
  }
}
