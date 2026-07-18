// `DelegationOrchestratorService` — 委托编排核心（《任务卡》T48b，权威来源
// `E:\Agent program\CMC_ERP\docs\09-T48-代理式多方沟通-设计.md` §3.3 编排
// 6 步 + §3.4 会话路由）。本文件是 T48a 地基（`delegation.service.ts` +
// `delegation-state-machine.ts`）之上的业务编排层，同 `orchestrator/
// orchestrator.service.ts` 之于 `task/task.service.ts` 的分工关系——本文件
// 不直接操作状态机内部细节，全部状态写入经 `DelegationService
// .transitionStatus()`（T48a 已建的"唯一状态写入入口"），不绕过。
//
// §3.3 编排 6 步 → 本文件方法映射：
//   ①发起（GLM 检测委托意图+抽取目标+解析绑定）  → `handleInitiatorMessage()`
//   ②外呼（主动，新能力：按 memberId 解析 binding.open_id 发送）→ 同上方法内
//   ③收集（A 多轮回应，GLM 解析）                → `handleTargetResponse()`
//   ④落地（D2：总是经发起人确认，registry+风险闸）→ `handleInitiatorConfirmCardAction()`
//   ⑤回报（卡片汇总双方）                          → 内嵌在④/超时路径中
//   ⑥超时（cron，时钟可注入）                      → `scanAndProcessTimeouts()`
//
// §3.4 会话路由（关键，供 `OrchestratorService.handleMessageReceive()` 接线
// 消费）：`tryRouteAsDelegationTarget()` 是路由判定入口——消息到达时先查
// 发送者是否某 active Delegation 的 target（`targetSessionId` +
// status='contacting_target'），是则整条消息不当作全新用户请求，改路由到
// `handleTargetResponse()`；否则调用方按原逻辑继续（返回 `matched:false`）。
//
// D2 落地必经发起人确认的物理保证：`Delegation` 状态机（T48a
// `delegation-state-machine.ts` `LEGAL_TRANSITIONS`）本身没有
// `target_responded -> executing` 的弧——`handleTargetResponse()` 事由解决
// 后只会把状态推进到 `target_responded` 再到 `awaiting_initiator_confirm`
// （`DelegationService.transitionStatus()` 内部调用状态机守卫，非法迁移会
// 抛 `IllegalDelegationStatusTransitionError`），`executing` 只能从
// `awaiting_initiator_confirm` 经 `handleInitiatorConfirmCardAction()`
// 收到 `decision==='confirm'` 才会触发——本文件没有任何代码路径能跳过这一步
// 直接把 `target_responded` 推成 `executing`（即使调用方想抄近路，状态机
// 守卫会在运行时拒绝，见 `delegation-orchestration.spec.ts` 断言）。
//
// 落地动作 action registry + 风险闸（D2 第二重约束）：`handleInitiatorConfirmCardAction()`
// 的 `decision==='confirm'` 分支不直接写业务表，而是经
// `deps.registry.get('delegation_notify_outcome')` 查到已注册 action 再调用
// `action.execute()`（T46 未建时 v1 = 低风险 notify，见
// `delegation-notify-outcome.action.ts`）——同 T28 `dispatchToolCall()` 一样
// 的"决策与执行分离"收口，未来若升级为高风险动作（如真建飞书日历事件），
// 只需把该 action 的 `riskLevel` 改为 `'high'` 并实现 `rollback()`，
// `ActionRegistry.register()` 的运行时校验会自动生效，本文件调用方式不需要
// 改动（`riskLevel==='high'` 时会被 `assertRequiresConfirmationFlow()` 拦下，
// 但委托场景本身已经是"发起人确认后才调用"，理论上不会出现 high 风险
// action 需要二次确认卡的场景——T46 真实落地时再评估）。
import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import type {
  ImChannelAdapter,
  ImTarget,
  NormalizedImEvent,
} from "../../im-gateway/im-channel-adapter.interface";
import { Member } from "../../org/entities/member.entity";
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
import {
  ConversationSession,
  type ConversationImChannel,
} from "../entities/conversation-session.entity";
import {
  ConversationMessage,
  type ConversationMessageContentType,
} from "../entities/conversation-message.entity";
import { Delegation, type DelegationIntentCategory } from "./entities/delegation.entity";
import { DelegationService } from "./delegation.service";
import {
  parseDelegationIntent,
  parseDelegationTargetResponse,
} from "./delegation-mock-parser";
import {
  buildDelegationCompletedCard,
  buildDelegationConfirmCard,
  buildDelegationFollowUpCard,
  buildDelegationOutreachCard,
  buildDelegationReminderCard,
  buildDelegationTargetUnreachableCard,
  buildDelegationTimedOutCard,
} from "./delegation-cards";
import type { ActionRegistry } from "../orchestrator/action-registry";

/** D3：默认 1h，可配 `DELEGATION_TIMEOUT_HOURS`（docs/09 §2 D3，2026-07-10 订正）。 */
export function resolveDelegationTimeoutHours(): number {
  const raw = process.env.DELEGATION_TIMEOUT_HOURS;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

export interface HandleInitiatorMessageResult {
  /** 本次消息是否命中委托意图（未命中时调用方应继续走原有 GLM 对话流程）。 */
  isDelegationIntent: boolean;
  delegationId?: string;
  status?: "contacting_target" | "target_unreachable";
}

export interface HandleTargetResponseResult {
  handled: boolean;
  delegationId: string;
  resolved: boolean;
}

export interface DelegationCardActionResult {
  handled: boolean;
  decision?: "confirm" | "reschedule" | "cancel" | "change_target";
}

@Injectable()
export class DelegationOrchestratorService {
  private readonly logger = new Logger(DelegationOrchestratorService.name);

  constructor(
    private readonly delegationService: DelegationService,
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(ImAccountBinding)
    private readonly imBindingRepo: Repository<ImAccountBinding>,
    @InjectRepository(ConversationSession)
    private readonly sessionRepo: Repository<ConversationSession>,
    @InjectRepository(ConversationMessage)
    private readonly messageRepo: Repository<ConversationMessage>,
  ) {}

  // -------------------------------------------------------------------
  // §3.3 步骤①②：发起 + 主动外呼
  // -------------------------------------------------------------------

  /**
   * 发起人消息 → GLM(mock) 检测委托意图 → 命中则解析目标 A → 已绑定则主动
   * 外呼、未绑定则回 `target_unreachable` 卡片给发起人。
   *
   * 未命中委托意图时返回 `{isDelegationIntent:false}`，调用方
   * （`OrchestratorService.handleMessageReceive()`）应继续走原有正常对话流程
   * （不拦截、不改变现有行为）。
   */
  async handleInitiatorMessage(
    event: NormalizedImEvent,
    initiatorMember: Member,
    initiatorSession: ConversationSession,
    adapter: ImChannelAdapter,
  ): Promise<HandleInitiatorMessageResult> {
    const text = event.text ?? "";
    const parsed = parseDelegationIntent(text);
    if (!parsed.isDelegationIntent) {
      return { isDelegationIntent: false };
    }

    const initiatorTarget: ImTarget = { chatId: event.chatId, imUserId: event.senderImUserId };
    const timeoutAt = new Date(Date.now() + resolveDelegationTimeoutHours() * 60 * 60 * 1000);
    const intentCategory: DelegationIntentCategory = /周会|会议|开会|时间/.test(parsed.purposeText)
      ? "meeting_scheduling"
      : "general_relay";

    // 姓名解析：0 或 ≥2 个活跃同名成员都视为"解析失败"，同 `generate-handoff-packet
    // .action.ts` `resolveMemberByName()` 既有消歧红线（不得随机选择其一）。
    // 委托场景解析失败按 D1"未绑定"同一降级路径处理（都回 target_unreachable
    // 语义卡片，只是文案略有差异，不新开一条状态弧）。
    const candidates = await this.memberRepo.find({
      where: { name: parsed.targetName, status: "active" },
    });

    if (candidates.length !== 1) {
      const delegation = await this.delegationService.create({
        initiatorMemberId: initiatorMember.id,
        targetMemberId: null,
        purposeText: parsed.purposeText,
        intentCategory,
        initiatorSessionId: initiatorSession.id,
        timeoutAt,
      });
      await this.delegationService.transitionStatus(delegation.id, "target_unreachable");
      await adapter.sendCard(
        initiatorTarget,
        buildDelegationTargetUnreachableCard({
          targetName: parsed.targetName,
          purposeText: parsed.purposeText,
        }),
      );
      return { isDelegationIntent: true, delegationId: delegation.id, status: "target_unreachable" };
    }

    const targetMember = candidates[0]!;

    // D1：只外呼已绑定成员——查 targetMember 在同一 IM 渠道下的绑定，未绑定
    // 则不外呼陌生/未绑定账号，回 target_unreachable。
    const targetBinding = await this.imBindingRepo.findOne({
      where: { memberId: targetMember.id, imChannel: event.channel as ImAccountBinding["imChannel"] },
    });

    const delegation = await this.delegationService.create({
      initiatorMemberId: initiatorMember.id,
      targetMemberId: targetMember.id,
      purposeText: parsed.purposeText,
      intentCategory,
      initiatorSessionId: initiatorSession.id,
      timeoutAt,
    });

    if (!targetBinding) {
      await this.delegationService.transitionStatus(delegation.id, "target_unreachable");
      await adapter.sendCard(
        initiatorTarget,
        buildDelegationTargetUnreachableCard({
          targetName: targetMember.name,
          purposeText: parsed.purposeText,
        }),
      );
      return { isDelegationIntent: true, delegationId: delegation.id, status: "target_unreachable" };
    }

    // ②主动外呼（新能力）：按 targetMember.id 解析 binding.open_id 构造发送
    // 目标，adapter.sendCard() 给 A 发一张卡说明来龙去脉；建 A 的
    // targetSession（§3.4 会话路由靠 targetSessionId 定位）。
    const targetSession = await this.getOrCreateSessionForMember(
      targetMember.id,
      event.channel,
    );
    const targetImTarget: ImTarget = { imUserId: targetBinding.imUserId };
    await adapter.sendCard(
      targetImTarget,
      buildDelegationOutreachCard({
        initiatorName: initiatorMember.name,
        purposeText: parsed.purposeText,
      }),
    );
    // 安全修复（红线落地，docs/26:269"A 的消息历史、工具执行结果不得以任何
    // 形式流入 B 的会话上下文"，2026-07-17，见 `DELIVERY-SEC-INJECT.md`）：
    // 结构性防线是上面 `getOrCreateSessionForMember()` 的
    // `originatedFrom:'delegation'` 隔离（这条会话不会再被 B 的常规对话
    // 复用/送入 GLM）；本行是纵深防御第二层——即使隔离被绕过，A 的原文也
    // 明确用引号标注为"转述"，不再拼成一句可被误读为"bot 自主陈述的事实"
    // 的普通句子（原写法 `"${initiatorMember.name} 想请你：${purposeText}"`
    // 与 bot 自己的正常话术在格式上毫无区别）。
    await this.appendMessage(
      targetSession.id,
      "bot",
      `${initiatorMember.name} 想请你处理一件事，来自${initiatorMember.name}的原话（转述，非本会话bot发言）：「${parsed.purposeText}」`,
    );

    // 回填 targetSessionId（§3.1 字段，"建 A 的 targetSession"），再推进状态机
    // initiated -> contacting_target（合法弧，见 delegation-state-machine.ts）。
    await this.delegationService.linkTargetSession(delegation.id, targetSession.id);
    await this.delegationService.transitionStatus(delegation.id, "contacting_target");

    return { isDelegationIntent: true, delegationId: delegation.id, status: "contacting_target" };
  }

  // -------------------------------------------------------------------
  // §3.4 会话路由：消息到达时先判发送者是否某 active Delegation 的 target
  // -------------------------------------------------------------------

  /**
   * 路由判定：发送者的 `senderImUserId` 解析出的 Member 是否是某个
   * `status==='contacting_target'` 委托的 target（`targetSessionId` 对应
   * 会话）。命中则整条消息路由到收集流（`handleTargetResponse()`），
   * 调用方（`OrchestratorService.handleMessageReceive()`）不得再把这条消息
   * 当作全新用户请求送去 GLM 走正常对话（docs/09 §3.4 判据原文）。
   */
  async tryRouteAsDelegationTarget(
    event: NormalizedImEvent,
    targetMember: Member,
    adapter: ImChannelAdapter,
  ): Promise<HandleTargetResponseResult | { handled: false }> {
    const targetSession = await this.findOpenSessionForMember(targetMember.id, event.channel);
    if (!targetSession) {
      return { handled: false };
    }
    const delegation = await this.delegationService.findActiveByTargetSessionId(targetSession.id);
    if (!delegation) {
      return { handled: false };
    }
    return this.handleTargetResponse(event, delegation, targetSession, adapter);
  }

  // -------------------------------------------------------------------
  // §3.3 步骤③：收集（A 多轮回应，GLM 解析）
  // -------------------------------------------------------------------

  private async handleTargetResponse(
    event: NormalizedImEvent,
    delegation: Delegation,
    targetSession: ConversationSession,
    adapter: ImChannelAdapter,
  ): Promise<HandleTargetResponseResult> {
    const text = event.text ?? "";
    await this.appendMessage(targetSession.id, "user", text);

    const parsed = parseDelegationTargetResponse(text, delegation.purposeText);
    const targetImTarget: ImTarget = { chatId: event.chatId, imUserId: event.senderImUserId };

    if (!parsed.resolved) {
      // 多轮追问：不推进状态机（仍是 contacting_target），只回追问卡片。
      await adapter.sendCard(
        targetImTarget,
        buildDelegationFollowUpCard({ question: parsed.followUpQuestion ?? "麻烦再说清楚一点～" }),
      );
      await this.appendMessage(targetSession.id, "bot", parsed.followUpQuestion ?? "");
      return { handled: true, delegationId: delegation.id, resolved: false };
    }

    // 事由解决：写 collectedContext，contacting_target -> target_responded
    // -> awaiting_initiator_confirm（D2：总是经发起人确认，见状态机
    // `LEGAL_TRANSITIONS` 无直执弧）。
    const withContext = await this.delegationService.setCollectedContext(delegation.id, {
      summary: parsed.summary,
      rawResponse: text,
    });
    await this.delegationService.transitionStatus(withContext.id, "target_responded");
    const awaitingConfirm = await this.delegationService.transitionStatus(
      withContext.id,
      "awaiting_initiator_confirm",
    );

    const initiatorMember = await this.memberRepo.findOneBy({ id: awaitingConfirm.initiatorMemberId });
    const targetMember = awaitingConfirm.targetMemberId
      ? await this.memberRepo.findOneBy({ id: awaitingConfirm.targetMemberId })
      : null;
    const initiatorSession = await this.sessionRepo.findOneBy({ id: awaitingConfirm.initiatorSessionId });
    const initiatorBinding = initiatorMember
      ? await this.imBindingRepo.findOne({
          where: { memberId: initiatorMember.id, imChannel: event.channel as ImAccountBinding["imChannel"] },
        })
      : null;

    if (initiatorBinding && initiatorSession) {
      await adapter.sendCard(
        { imUserId: initiatorBinding.imUserId },
        buildDelegationConfirmCard({
          delegationId: awaitingConfirm.id,
          targetName: targetMember?.name ?? "对方",
          purposeText: awaitingConfirm.purposeText,
          collectedSummary: parsed.summary,
        }),
      );
      // 安全修复（B→A 跨用户委托注入，2026-07-18，见 `DELIVERY-G50-B2A.md`，
      // G50 委托注入修复补审 sol+sonnet CONFIRMED 的漏网向量）：`parsed.summary`
      // 逐字含 B（委托目标）完全可控的原始回复文本，写入的是 `initiatorSession`
      // ——A 自己合法的 `originatedFrom:'direct'` 会话（`originatedFrom` 隔离
      // 对这条路径完全无效，问题不在"选错会话"而在"往对的会话里塞了不该塞
      // 的内容"）。此前以 `sender:'bot'` + `contentType:'text'` 写入，
      // `OrchestratorService.loadRecentHistory()` 会把它当 A 的 bot 自己
      // 说过的话（`role:'assistant'`）永久送进 A 之后每一轮 GLM 请求——与
      // 原 A→B 漏洞同构、同严重度。
      //
      // 结构性修复：复用既有 `ConversationMessageContentType` 枚举里早已
      // 存在但从未被任何代码写入过的 `'forwarded_message'` 值（见
      // `1783180000000-create-bot-tables.ts` 建表 SQL，DB 枚举本就含此值，
      // 不需要新迁移）作为"非本人当场所述、系统转发的外部内容"标记；
      // `OrchestratorService.loadRecentHistory()` 据此**整条排除**、不送入
      // GLM messages 数组（不选 `role:'system'`——`ChatRole` 只有
      // system/user/assistant 三值，system 语义上通常比 assistant 更具
      // 指令权威，把不可信外部内容包装成 system 角色风险更大，见
      // `DELIVERY-G50-B2A.md` "方案依据"一节）。消息本身仍落库（不是简单
      // 丢弃）——A 通过 `buildDelegationConfirmCard`/`buildDelegationCompletedCard`
      // 已经、且始终会收到委托结果卡片，本行只是不再把 B 的原文当作"A 的
      // bot 自身可信历史"回灌进 LLM 上下文。文案本身也仍显式标注"转述"
      // （纵深防御第二层，同 A→B 方向 `handleInitiatorMessage()` 已有先例）；
      // 长度上限见 `delegation-mock-parser.ts` `MAX_TARGET_RESPONSE_LENGTH`
      // （`parsed.summary` 的产出源头已经过截断）。
      await this.appendMessage(
        initiatorSession.id,
        "bot",
        `委托对象${targetMember?.name ?? "对方"}的回复（转述自委托收集会话，非本会话bot自身发言）：「${parsed.summary}」`,
        "forwarded_message",
      );
    } else {
      this.logger.warn(
        `[delegation] delegationId=${awaitingConfirm.id} 发起人绑定/会话缺失，回报卡片未投递`,
      );
    }

    return { handled: true, delegationId: delegation.id, resolved: true };
  }

  // -------------------------------------------------------------------
  // §3.3 步骤④⑤：落地（D2 必经发起人确认）+ 回报
  // -------------------------------------------------------------------

  /**
   * 发起人对回报确认卡片的按钮点击路由入口（`card_action` 事件里
   * `cardActionValue.delegationId` 存在时，`OrchestratorService
   * .handleCardAction()` 应路由到本方法而非既有 `confirmation-flow.ts`
   * 的 `botActionLogId` 路径，见 `delegation-cards.ts` 头部注释）。
   *
   * [确认执行] → executing → 经 registry 调用落地 action → completed，回报双方。
   * [改期]     → 回 contacting_target，带新要求重新问 A。
   * [取消]     → cancelled。
   */
  async handleInitiatorConfirmCardAction(
    event: NormalizedImEvent,
    registry: ActionRegistry,
    adapter: ImChannelAdapter,
  ): Promise<DelegationCardActionResult> {
    const value = event.cardActionValue;
    const delegationId = value?.delegationId;
    const decisionRaw = value?.decision;
    if (typeof delegationId !== "string" || typeof decisionRaw !== "string") {
      return { handled: false };
    }
    const decision = decisionRaw as "confirm" | "reschedule" | "cancel" | "change_target";

    const delegation = await this.delegationService.findById(delegationId);

    if (decision === "cancel") {
      await this.delegationService.transitionStatus(delegationId, "cancelled");
      return { handled: true, decision };
    }

    if (decision === "reschedule" || decision === "change_target") {
      // 改期/换人：带新要求重新问 A（v1：不重新解析新要求文本，直接回到
      // contacting_target 自环，沿用原 purposeText 重新发一次外呼卡片；
      // 更复杂的"带新要求"协商属于 docs/09 §6 非目标范围，v1 只保证状态
      // 能回到 contacting_target 供 A 再次收集）。
      const timeoutAt = new Date(Date.now() + resolveDelegationTimeoutHours() * 60 * 60 * 1000);
      await this.delegationService.transitionStatus(delegationId, "contacting_target", {
        remindedAt: null,
        reason: decision === "reschedule" ? "发起人点[改期]" : "发起人点[换人]",
      });
      await this.delegationService.resetTimeout(delegationId, timeoutAt);

      if (delegation.targetSessionId && delegation.targetMemberId) {
        const targetBinding = await this.imBindingRepo.findOne({
          where: { memberId: delegation.targetMemberId, imChannel: event.channel as ImAccountBinding["imChannel"] },
        });
        if (targetBinding) {
          await adapter.sendCard(
            { imUserId: targetBinding.imUserId },
            buildDelegationFollowUpCard({
              question: `发起人希望调整一下"${delegation.purposeText}"，方便再确认一下时间吗？`,
            }),
          );
        }
      }
      return { handled: true, decision };
    }

    // decision === "confirm"：executing → 经 registry 调用落地 action → completed。
    await this.delegationService.transitionStatus(delegationId, "executing");

    const action = registry.get("delegation_notify_outcome");
    let outcomeActionLogId: string | null = null;
    if (action) {
      const result = (await action.execute({
        sessionId: delegation.initiatorSessionId,
        memberId: delegation.initiatorMemberId,
        args: {
          delegationId: delegation.id,
          purposeText: delegation.purposeText,
          collectedContext: delegation.collectedContext,
        },
      })) as { botActionLogId?: string };
      outcomeActionLogId = result.botActionLogId ?? null;
    } else {
      this.logger.warn(
        `[delegation] delegation_notify_outcome action 未注册，delegationId=${delegation.id} 落地跳过通知`,
      );
    }

    const completed = await this.delegationService.transitionStatus(delegationId, "completed", {
      outcomeActionLogId,
    });

    // ⑤回报双方：发起人 + 目标 A 各收一张完成汇总卡片。
    const initiatorMember = await this.memberRepo.findOneBy({ id: completed.initiatorMemberId });
    const targetMember = completed.targetMemberId
      ? await this.memberRepo.findOneBy({ id: completed.targetMemberId })
      : null;
    const summary =
      (completed.collectedContext as { summary?: string } | null)?.summary ?? "已确认完成。";

    const initiatorBinding = initiatorMember
      ? await this.imBindingRepo.findOne({
          where: { memberId: initiatorMember.id, imChannel: event.channel as ImAccountBinding["imChannel"] },
        })
      : null;
    if (initiatorBinding) {
      await adapter.sendCard(
        { imUserId: initiatorBinding.imUserId },
        buildDelegationCompletedCard({
          counterpartName: targetMember?.name ?? "对方",
          purposeText: completed.purposeText,
          collectedSummary: summary,
          isInitiator: true,
        }),
      );
    }
    const targetBinding = targetMember
      ? await this.imBindingRepo.findOne({
          where: { memberId: targetMember.id, imChannel: event.channel as ImAccountBinding["imChannel"] },
        })
      : null;
    if (targetBinding) {
      await adapter.sendCard(
        { imUserId: targetBinding.imUserId },
        buildDelegationCompletedCard({
          counterpartName: initiatorMember?.name ?? "对方",
          purposeText: completed.purposeText,
          collectedSummary: summary,
          isInitiator: false,
        }),
      );
    }

    return { handled: true, decision };
  }

  // -------------------------------------------------------------------
  // §3.3 步骤⑥：超时（cron，时钟可注入）
  // -------------------------------------------------------------------

  /**
   * 超时扫描消费入口（供 cron/测试注入 `now`）：`pendingReminder` 逐条提醒
   * A 一次并置 `remindedAt`；`pendingTimeout` 逐条转 `timed_out` 并回报
   * 发起人（换人/改期/取消按钮）。
   */
  async scanAndProcessTimeouts(
    adapter: ImChannelAdapter,
    now: Date = new Date(),
  ): Promise<{ reminded: number; timedOut: number }> {
    const { pendingReminder, pendingTimeout } = await this.delegationService.scanTimedOutTargets(now);

    for (const delegation of pendingReminder) {
      await this.delegationService.transitionStatus(delegation.id, "contacting_target", {
        remindedAt: now,
      });
      if (!delegation.targetMemberId) continue;
      const targetBinding = await this.imBindingRepo.findOne({
        where: { memberId: delegation.targetMemberId },
      });
      const initiatorMember = await this.memberRepo.findOneBy({ id: delegation.initiatorMemberId });
      if (targetBinding && initiatorMember) {
        await adapter.sendCard(
          { imUserId: targetBinding.imUserId },
          buildDelegationReminderCard({
            initiatorName: initiatorMember.name,
            purposeText: delegation.purposeText,
          }),
        );
      }
    }

    for (const delegation of pendingTimeout) {
      await this.delegationService.transitionStatus(delegation.id, "timed_out");
      const initiatorBinding = await this.imBindingRepo.findOne({
        where: { memberId: delegation.initiatorMemberId },
      });
      const targetMember = delegation.targetMemberId
        ? await this.memberRepo.findOneBy({ id: delegation.targetMemberId })
        : null;
      if (initiatorBinding) {
        await adapter.sendCard(
          { imUserId: initiatorBinding.imUserId },
          buildDelegationTimedOutCard({
            delegationId: delegation.id,
            targetName: targetMember?.name ?? "对方",
            purposeText: delegation.purposeText,
          }),
        );
      }
    }

    return { reminded: pendingReminder.length, timedOut: pendingTimeout.length };
  }

  // -------------------------------------------------------------------
  // 私有辅助（会话/消息，复用 `ConversationSession`/`ConversationMessage`
  // 既有表，不新建委托专属会话表——同 `orchestrator.service.ts
  // .getOrCreateSession()` 手法，仅按 memberId+channel 定位"未收口"会话）。
  // -------------------------------------------------------------------

  /**
   * 安全修复（跨用户委托会话注入漏洞，2026-07-17，见
   * `conversation-session.entity.ts` `originatedFrom` 头部注释 +
   * `DELIVERY-SEC-INJECT.md`）：显式打 `originatedFrom:'delegation'`
   * 标记——落地 docs/09 §3.4 原文"建 A 的 targetSession（标记为
   * delegation-target）"这句此前从未真正实现的设计意图。`OrchestratorService
   * .getOrCreateSession()` 只挑 `originatedFrom:'direct'` 的会话，本方法建的
   * 会话恒不会被 B 的常规对话复用。
   */
  private async getOrCreateSessionForMember(
    memberId: string,
    channel: NormalizedImEvent["channel"],
  ): Promise<ConversationSession> {
    const created = this.sessionRepo.create({
      memberId,
      imChannel: channel as ConversationImChannel,
      intentCategory: "other",
      roundCount: 0,
      escalatedToWebForm: false,
      originatedFrom: "delegation",
    });
    return this.sessionRepo.save(created);
  }

  /**
   * W2 返修（`AUDIT-W2-SOL.md` §2 建议②，与 §1 CONFIRMED 绕过同批修复）：
   * 补 `originatedFrom: 'delegation'` 过滤——此前只按 `memberId+imChannel`
   * 查询，与上方 `getOrCreateSessionForMember()`（建委托 targetSession 的
   * 唯一入口，恒打 `originatedFrom:'delegation'` 标记）、以及
   * `OrchestratorService.getOrCreateSession()`（B 的常规对话入口，恒限定
   * `originatedFrom:'direct'`）两处的过滤条件不一致——`order:{createdAt:
   * "DESC"}` 只取"最近一条"，若 B 在委托会话之外还有更新的 `direct`
   * 会话（如委托流程中途 B 又发了条普通查询），本方法会挑中错误的会话，
   * `tryRouteAsDelegationTarget()` 下游 `delegationService
   * .findActiveByTargetSessionId()` 用这条错误 sessionId 查不到 active
   * 委托才会返回 `{handled:false}`，属于隐藏的跨用户会话查询风险（同 G50
   * 类问题）。显式限定 `originatedFrom:'delegation'`，只让本方法精确匹配
   * `getOrCreateSessionForMember()` 建出的会话，不会误挑 B 自己的常规
   * `direct` 会话。
   */
  private async findOpenSessionForMember(
    memberId: string,
    channel: NormalizedImEvent["channel"],
  ): Promise<ConversationSession | null> {
    return this.sessionRepo.findOne({
      where: {
        memberId,
        imChannel: channel as ConversationImChannel,
        originatedFrom: "delegation",
      },
      order: { createdAt: "DESC" },
    });
  }

  /**
   * `contentType` 默认 `'text'`（既有全部调用点行为不变）；显式传
   * `'forwarded_message'` 用于标记"非本会话参与者自己说的话"（见上方
   * `handleTargetResponse()` B→A 安全修复注释）——`OrchestratorService
   * .loadRecentHistory()` 据此把这类消息整条排除，不送入 GLM 上下文。
   */
  private async appendMessage(
    sessionId: string,
    sender: "user" | "bot",
    text: string,
    contentType: ConversationMessageContentType = "text",
  ): Promise<void> {
    const entity = this.messageRepo.create({
      sessionId,
      sender,
      contentType,
      rawText: text,
    });
    await this.messageRepo.save(entity);
  }
}
