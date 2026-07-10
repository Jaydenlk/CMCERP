// `handoff/` 模块核心业务逻辑 — 《接口》§3.3 全部 4 个端点。
//
// 红线核对（《任务卡》T16"禁止触碰清单"逐条对应实现位置）：
// 1. "交接必须在同一事务内结束当前持有段并新开一段（`HoldingTraceRecord`），
//    不得产生持有轨迹断层" —— 见 `createHandoff()` 内 `this.taskRepo.manager
//    .transaction()` 包裹的全部读写：关闭旧段（或补建已结束的引导段）与
//    开新段在同一数据库事务内提交，任一步失败整体回滚，不产生"新段已开但
//    旧段未关"或反之的中间态。
// 2. "非当前持有人发起交接 → FORBIDDEN_ROLE" —— 见 `createHandoff()` 顶部
//    `getConfirmedHolderIds()` 校验。
//
// 依赖方向（《任务卡》T16"依赖 T12 但不反向依赖"）：本模块直接注入
// `Task`/`TaskAssignment`/`TaskStateLog`（`../task/entities/`）仓储读取，
// 不导入/调用 `../task/task.service.ts`——与 `../privacy/guards/visibility.guard.ts`
// 直接注入 `Member`/`RoleAssignment` 仓储而非依赖 `org.service.ts` 同一设计
// 思路：跨模块协作走"共享实体 + 各自实现查询"，不走"调用另一模块私有方法"，
// 避免模块间产生反向耦合，也避免修改已合并模块的既有文件（降低并行任务
// 合并冲突面）。`getConfirmedHolderIds()`/`isTaskVisible()` 因此与
// `../task/task.service.ts` 同名私有方法逻辑一致但各自独立实现，属刻意重复
// （两处均已注明来源与理由，非未察觉的复制粘贴）。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Repository } from "typeorm";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { computeRoleCodes, RoleCode } from "../auth/role-code.util";
import { validationFailed } from "../auth/http-error.util";
import { Task } from "../task/entities/task.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { TaskStateLog } from "../task/entities/task-state-log.entity";
import { HandoffPacket } from "./entities/handoff-packet.entity";
import { HoldingTraceRecord } from "./entities/holding-trace-record.entity";
import { CreateHandoffDto } from "./dto/create-handoff.dto";
import { forbiddenRole, forbiddenVisibility, notFound } from "./handoff-http-error.util";
import { toHandoffPacketView, toHoldingTraceView } from "./handoff-view.util";

@Injectable()
export class HandoffService {
  constructor(
    @InjectRepository(Member) private readonly memberRepo: Repository<Member>,
    @InjectRepository(RoleAssignment)
    private readonly roleAssignmentRepo: Repository<RoleAssignment>,
    @InjectRepository(Task) private readonly taskRepo: Repository<Task>,
    @InjectRepository(TaskAssignment)
    private readonly taskAssignmentRepo: Repository<TaskAssignment>,
    @InjectRepository(TaskStateLog)
    private readonly taskStateLogRepo: Repository<TaskStateLog>,
    @InjectRepository(HandoffPacket)
    private readonly handoffPacketRepo: Repository<HandoffPacket>,
    @InjectRepository(HoldingTraceRecord)
    private readonly holdingTraceRepo: Repository<HoldingTraceRecord>,
  ) {}

  // ---------------------------------------------------------------------
  // POST /tasks/:id/handoff（《接口》§3.3 行1）
  // ---------------------------------------------------------------------

  async createHandoff(callerId: string, taskId: string, dto: CreateHandoffDto) {
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    const holderIds = await this.getConfirmedHolderIds(task.id);
    if (!holderIds.includes(callerId)) {
      throw forbiddenRole("这个任务现在不是你在跟进，没法发起交接");
    }

    const toMember = await this.memberRepo.findOneBy({ id: dto.toMemberId });
    if (!toMember || toMember.status === "departed") {
      throw validationFailed("这个人不在系统里了，换个人交接");
    }

    const progressSummary = this.requireNonEmpty(dto.progressSummary, "当前进度说明");
    const completedSummary = this.requireNonEmpty(dto.completedSummary, "已完成的内容");
    const remainingSummary = this.requireNonEmpty(dto.remainingSummary, "还剩的待办");

    return this.taskRepo.manager.transaction(async (manager) => {
      const handoffPacketRepo = manager.getRepository(HandoffPacket);
      const holdingTraceRepo = manager.getRepository(HoldingTraceRecord);
      const taskStateLogRepo = manager.getRepository(TaskStateLog);

      const now = new Date();
      const packet = await handoffPacketRepo.save(
        handoffPacketRepo.create({
          taskId: task.id,
          fromMemberId: callerId,
          toMemberId: dto.toMemberId,
          handoffStage: task.progressStage,
          progressSummary,
          materialLocationUrl: dto.materialLocationUrl,
          completedSummary,
          remainingSummary,
          notesAndPitfalls: dto.notesAndPitfalls ?? null,
          // 见 `entities/handoff-packet.entity.ts` 头部"关键决定"：
          // `BotActionLog`（T28）落地前，人工直调路径恒写 null。
          generatedByBotActionLogId: null,
          pushedAt: now,
          acknowledgedAt: null,
        }),
      );

      const openSegment = await holdingTraceRepo.findOne({
        where: { taskId: task.id, endAt: IsNull() },
      });
      if (openSegment) {
        openSegment.endAt = now;
        await holdingTraceRepo.save(openSegment);
      } else {
        // 引导首段：本模块落地前，任务受理/派发流程（T12）未建立
        // `HoldingTraceRecord`，本任务下首次交接时该任务尚无任何持有段
        // 记录。为避免"任务受理到第一次交接"之间出现完全没有持有人记录的
        // 空档，借 `TaskStateLog` 首次迁入 `accepted_in_progress` 的时间点
        // 补建一条已结束的引导段，归属本次交接发起人；若该日志缺失（理论上
        // 不应发生，防御性兜底）退回任务创建时间。
        const acceptedLogs = await taskStateLogRepo.find({
          where: { taskId: task.id, toStatus: "accepted_in_progress" },
        });
        const earliestAcceptedAt = acceptedLogs
          .map((log) => log.createdAt.getTime())
          .sort((a, b) => a - b)[0];
        const bootstrapStartAt =
          earliestAcceptedAt !== undefined ? new Date(earliestAcceptedAt) : task.createdAt;
        await holdingTraceRepo.save(
          holdingTraceRepo.create({
            taskId: task.id,
            holderMemberId: callerId,
            stageLabel: task.progressStage,
            startAt: bootstrapStartAt,
            endAt: now,
            relatedHandoffPacketId: null,
          }),
        );
      }

      await holdingTraceRepo.save(
        holdingTraceRepo.create({
          taskId: task.id,
          holderMemberId: dto.toMemberId,
          stageLabel: task.progressStage,
          startAt: now,
          endAt: null,
          relatedHandoffPacketId: packet.id,
        }),
      );

      return { handoffPacket: toHandoffPacketView(packet) };
    });
  }

  // ---------------------------------------------------------------------
  // GET /tasks/:id/handoff-packets（《接口》§3.3 行2）
  // ---------------------------------------------------------------------

  async listHandoffPackets(callerId: string, taskId: string) {
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    const caller = await this.getCallerContext(callerId);
    if (!this.isDHPlus(caller.roleCodes)) {
      const related = await this.isRelatedParty(task, callerId);
      if (!related) throw forbiddenVisibility();
    }

    const packets = await this.handoffPacketRepo.find({ where: { taskId: task.id } });
    const sorted = packets.slice().sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return { data: sorted.map(toHandoffPacketView) };
  }

  // ---------------------------------------------------------------------
  // POST /handoff-packets/:id/acknowledge（《接口》§3.3 行3）
  // ---------------------------------------------------------------------

  async acknowledgeHandoffPacket(callerId: string, packetId: string) {
    const packet = await this.handoffPacketRepo.findOneBy({ id: packetId });
    if (!packet) throw notFound();

    if (packet.toMemberId !== callerId) {
      throw forbiddenRole("这个交接包不是发给你的，没法确认");
    }

    packet.acknowledgedAt = new Date();
    const saved = await this.handoffPacketRepo.save(packet);
    return { handoffPacket: toHandoffPacketView(saved) };
  }

  // ---------------------------------------------------------------------
  // GET /tasks/:id/holding-trace（《接口》§3.3 行4）
  // ---------------------------------------------------------------------

  async getHoldingTrace(callerId: string, taskId: string) {
    const task = await this.taskRepo.findOneBy({ id: taskId });
    if (!task) throw notFound();

    const caller = await this.getCallerContext(callerId);
    if (!this.isDHPlus(caller.roleCodes)) {
      const related = await this.isRelatedParty(task, callerId);
      if (!related) throw forbiddenVisibility();
    }

    const records = await this.holdingTraceRepo.find({ where: { taskId: task.id } });
    const sorted = records.slice().sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
    return { data: sorted.map(toHoldingTraceView) };
  }

  // ---------------------------------------------------------------------
  // 交接回滚（BOT-RISKGATE 卡，红-3 修复；append-only 新增，不改既有方法）
  //
  // 背景：`generate_handoff_packet` Bot 工具经本卡改判为 high 风险（同事务
  // 即时把持有责任转移给他人，命中"影响他人/创建义务"rubric），类型层因此
  // 强制其实现 `rollback()`。交接的正向写（`createHandoff()`）在单事务内
  // "结束旧持有段 + 新开一段 + 建 HandoffPacket"，回滚必须在单事务内对称
  // 撤销：删掉该 packet 新开的持有段、把它结束掉的上一段 `endAt` 复位为
  // null（重新成为当前持有段）、删除 packet 本身。放在本 Service 而非 Bot
  // action 里，是因为持有段事务逻辑本就属本模块职责（与 `createHandoff()`
  // 同源），不把 `HoldingTraceRecord` 仓储访问漏进 Bot 层（单一职责）。
  //
  // 权限：本方法不做 caller 角色门——回滚仅由本卡管理端 REST 端点
  // （`POST /bot/action-logs/:id/rollback`，`VisibilityGuard` 限定 DH+/+SA）
  // 触发，权限在端点层已把关；本方法是纯数据一致性撤销，同 `KnowledgeService
  // .unpublishItem()`（publish 回滚）一样不重复设二道角色门。
  // ---------------------------------------------------------------------

  async revertHandoff(taskId: string): Promise<void> {
    // 高风险确认卡片/BotActionLog 记录的目标实体是 `taskId`（packet 在
    // execute 时才产生、无法在确认阶段预知），故回滚按 taskId 定位"该任务
    // 最近一次交接"撤销——正向 execute 只产生一条 packet，随后立即回滚是
    // 唯一预期路径；取该任务 `pushedAt` 最新的 packet 作为撤销目标。
    const packets = await this.handoffPacketRepo.find({ where: { taskId } });
    if (packets.length === 0) {
      throw notFound("这次交接记录找不到了，可能已经被回滚过");
    }
    const packet = packets
      .slice()
      .sort((a, b) => b.pushedAt.getTime() - a.pushedAt.getTime())[0]!;

    await this.taskRepo.manager.transaction(async (manager) => {
      const handoffPacketRepo = manager.getRepository(HandoffPacket);
      const holdingTraceRepo = manager.getRepository(HoldingTraceRecord);

      // 该 packet 新开的持有段（`relatedHandoffPacketId=packet.id` 且仍未
      // 结束）——正是要撤销的"新持有人段"。
      const openedSegment = await holdingTraceRepo.findOne({
        where: { relatedHandoffPacketId: packet.id, endAt: IsNull() },
      });

      // 被该 packet 结束掉的上一段（`endAt` 恰为 packet.pushedAt，且不是
      // 本次新开那段）——把它的 `endAt` 复位为 null，重新成为当前持有段。
      if (openedSegment) {
        const previousSegment = await holdingTraceRepo.findOne({
          where: { taskId: packet.taskId, endAt: packet.pushedAt },
        });
        if (previousSegment) {
          previousSegment.endAt = null;
          await holdingTraceRepo.save(previousSegment);
        }
        await holdingTraceRepo.delete({ id: openedSegment.id });
      }

      await handoffPacketRepo.delete({ id: packet.id });
    });
  }

  // ---------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------

  private requireNonEmpty(value: string | undefined, fieldLabel: string): string {
    if (!value || value.trim().length === 0) {
      throw validationFailed(`《${fieldLabel}》还没填，写一下再提交`);
    }
    return value;
  }

  private async getCallerContext(
    memberId: string,
  ): Promise<{ member: Member; roleCodes: RoleCode[] }> {
    const member = await this.memberRepo.findOneBy({ id: memberId });
    if (!member) throw notFound("没找到你的成员信息，重新登录看看");
    const activeRoleAssignments = await this.roleAssignmentRepo.find({
      where: { memberId, endedAt: IsNull() },
    });
    const roleCodes = computeRoleCodes(member, activeRoleAssignments);
    return { member, roleCodes };
  }

  private isDHPlus(roleCodes: RoleCode[]): boolean {
    return roleCodes.includes("DH") || roleCodes.includes("IC");
  }

  /** 当前持有人：该任务下 `confirmStatus='confirmed'` 的受邀人/抢单人集合（同 `../task/task.service.ts` 同名私有方法，见本文件头部"依赖方向"说明）。 */
  private async getConfirmedHolderIds(taskId: string): Promise<string[]> {
    const assignments = await this.taskAssignmentRepo.find({
      where: { taskId, confirmStatus: "confirmed" },
    });
    const ids = new Set<string>();
    for (const a of assignments) {
      if (a.inviteeMemberId) ids.add(a.inviteeMemberId);
      if (a.claimedByMemberId) ids.add(a.claimedByMemberId);
    }
    return [...ids];
  }

  /**
   * 《接口》§3.3 行2/行4"相关方"判据：任务创建人、派发/受邀/抢单相关人、
   * 已产生的交接包发起人/接手人，均视为相关方；接口文档本节权限列未列出
   * `+PL`，故本方法不做项目组长扩展（与 `../task/task.service.ts`
   * `isTaskVisible()` 覆盖范围刻意不同，各自照各自模块对应接口文档行严格
   * 对齐，不跨文档行套用更宽的判据）。
   */
  private async isRelatedParty(task: Task, callerId: string): Promise<boolean> {
    if (task.createdByMemberId === callerId) return true;

    const assignments = await this.taskAssignmentRepo.find({ where: { taskId: task.id } });
    if (
      assignments.some(
        (a) =>
          a.inviteeMemberId === callerId ||
          a.claimedByMemberId === callerId ||
          a.assignedByMemberId === callerId,
      )
    ) {
      return true;
    }

    const packets = await this.handoffPacketRepo.find({ where: { taskId: task.id } });
    return packets.some((p) => p.fromMemberId === callerId || p.toMemberId === callerId);
  }
}
