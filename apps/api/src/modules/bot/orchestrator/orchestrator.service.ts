// `OrchestratorService` — bot/orchestrator 核心框架的编排入口（《任务卡》T28
// 核心交付："让机器人真正活起来"的端到端 loop）。
//
// 端到端 loop（用户在 IM 内发一条消息 → Bot 有反应）：
//   ① 收到 `NormalizedImEvent`（message_receive，来自 `im-gateway/` T08/T08fix
//      已完成的签名校验+去重+归一化）
//   ② 立刻回 👀 表情（`ImChannelAdapter.addReaction`，处理中反馈，参照
//      PrismV3 `add_reaction` UX；表情为增强体验，失败不阻断主链路）
//   ③ 调 `LlmService.chat()`（GLM 理解意图+生成回复；`tools` 参数传入
//      `registry.toToolDefinitions()`，GLM 只产出文本或 `tool_calls`，真正
//      数据库写入走 §3 REST 服务层，见《接口设计》§4.0 第3点不变量——本卡
//      不实现具体工具 T29-T32，但 `tool_calls` 契约与路由本身在本卡（返修）
//      已打通：`chatResult.toolCalls` 非空时逐个按 riskLevel 路由——
//      low 经 `dispatchToolCall()` 直接执行；high 改走
//      `submitHighRiskAction()` 转确认卡片，物理禁止直接 execute()）。
//   ④ send 回复给用户——飞书交互式卡片（`ImChannelAdapter.sendCard`，
//      `msg_type=interactive`；《任务卡》T47 交付物①，原先走
//      `sendMessage()` 纯文本，飞书不渲染 markdown，GLM 回复里的
//      `**加粗**` 原样显示星号）。场景化选择卡片形态（不滥用富卡片，见
//      `selectReplyCard()`/`bot-reply-card.ts` 头部注释）：纯对话（无
//      `tool_calls`）用轻量卡片（一个 markdown 元素包住 GLM 回复，只为让
//      markdown 真正渲染）；产出了 `tool_calls`（建任务/查询/需确认等
//      结构化场景）用富卡片（结构化字段，必要时带按钮）。
//      W-DELIVERY 返修（`AUDIT-W2-RETURNFIX-SOL.md` §5/§9 CONFIRMED）：
//      微信通道 `WechatAdapter.sendCard()` 按设计恒返回
//      `errorCode:"UNSUPPORTED_CHANNEL_CAPABILITY"`（微信协议无富交互
//      卡片），此前调用方从不检查这个返回值——净效果是微信用户永远收不到
//      任何文字回复。改经 `deliverCard()` 统一投递：`sendCard()` 命中该
//      哨兵错误码时，把同一份 `card` 经 `cardToPlainText()` 降级为纯文本
//      再调 `adapter.sendMessage()` 补投，飞书通道 `sendCard()` 正常
//      `success:true`，`deliverCard()` 对其是恒等调用，零行为改变。
//   ⑤ 撤掉 👀 表情（`ImChannelAdapter.removeReaction`）
//
// 未绑定发送者（《任务卡》T47 交付物④）：此前静默 WARN+return，2026-07-09
// 真机 demo 实测发现陌生 open_id 消息被静默丢弃、用户不知道发生了什么。
// 改为回一张引导卡片说明"请先登录 ERP 并绑定飞书账号"；同一未绑定用户短
// 时间内重复发消息只回一次（复用幂等中间件同一套机制，`scope` 用更长的
// 窗口避免刷屏，见 `UNBOUND_GUIDANCE_DEDUP_WINDOW_MS`）。
//
// 危险区不变量落地：
// - 幂等（《接口设计》§1.2）：以 `messageId` 为幂等键，10 分钟窗口内同一条
//   消息只处理一次（`im-gateway/` 的 `MessageDedupStore` 已在更早层去重一次，
//   本层是 action 级/orchestrator 级的第二道防线，供未来非 IM 入口（如
//   T33 网页对话窗直接调用本 service）复用同一条幂等路径）。
// - 高风险 action 未经确认卡片禁止直接执行（`confirmation-flow.ts`
//   `assertRequiresConfirmationFlow`）——`handleMessageReceive()` 在把
//   GLM `tool_calls` 路由给具体 action 前，先按 `action.riskLevel` 分流：
//   high 风险绝不传给 `dispatchToolCall()`/`action.execute()`，只会调用
//   `submitHighRiskAction()`（`dispatchToolCall()` 内部仍保留
//   `assertRequiresConfirmationFlow()` 兜底拒绝，双重防线）。
// - 批量目标 ≥5 直接返回深链（`action-registry.ts` `shouldReturnDeepLink`）。
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Repository } from "typeorm";
import type {
  CardPayload,
  ImChannelAdapter,
  ImTarget,
  NormalizedImEvent,
} from "../../im-gateway/im-channel-adapter.interface";
import { LlmService } from "../../llm/llm.service";
import type { ChatMessage } from "../../llm/llm.provider.interface";
import { Member } from "../../org/entities/member.entity";
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
// W2（docs/26 §5 生活化只读接入大脑）——微信个人号绑定走独立
// `MemberWechatBinding` 实体（不是 `ImAccountBinding` 第四渠道值，见该实体
// 头部注释"为什么不复用 ImAccountBinding"），`resolveMember()` 需要按渠道
// 分流查询表。
import { MemberWechatBinding } from "../../im-gateway/wechat/entities/member-wechat-binding.entity";
import { ChannelCapabilityPolicy } from "./channel-capability-policy";
import {
  ConversationSession,
  type ConversationImChannel,
  type ConversationIntentCategory,
} from "../entities/conversation-session.entity";
import { ConversationMessage } from "../entities/conversation-message.entity";
import { BotActionLog } from "../entities/bot-action-log.entity";
import {
  ActionRegistry,
  buildBatchDeepLink,
  shouldReturnDeepLink,
} from "./action-registry";
import {
  assertRequiresConfirmationFlow,
  handleConfirmationDecision,
  submitForConfirmation,
  type BotActionLogPatch,
  type BotActionLogPort,
  type ConfirmationCardPort,
} from "./confirmation-flow";
import { claimIdempotency, InMemoryIdempotencyStore, type IdempotencyStore } from "./idempotency";
// G48——批量深链 token 真实持久化，见 `TaskBatchTokenStore` 文件头部注释与
// `resolveBatchOrDeepLink()` 方法内注释。`@Optional()`（同 `idempotencyStore`
// 一样的既有约定）：本服务已有的既有单测（`orchestrator.spec.ts`）用
// `Test.createTestingModule({ providers: [OrchestratorService, ...] })`
// 装配，未提供该依赖时不应编译失败——真实运行路径由 `bot.module.ts`
// （`imports: [TaskModule]` 已导出 `TaskBatchTokenStore`）注入真实实例。
import { TaskBatchTokenStore } from "../../task/task-batch-token.store";
import {
  buildLightweightReplyCard,
  buildStructuredCard,
  buildUnboundGuidanceCard,
  cardToPlainText,
  type CardField,
} from "./bot-reply-card";

export const IDEMPOTENCY_STORE = Symbol("BOT_IDEMPOTENCY_STORE");

/** 默认追问轮数上限（PRD §8 验收基线"Bot 立项对话轮数不超过 5 轮"）。 */
export const MAX_ROUND_COUNT_BEFORE_ESCALATION = 5;

/**
 * "处理中"表情反馈的默认 emoji_type（《任务卡》T47 交付物②）。
 *
 * 原为 `"EYES"`：2026-07-09 真机 demo 实测飞书返回 code 231001
 * "reaction type is invalid"——查官方《表情文案说明》
 * （https://open.feishu.cn/document/server-docs/im-v1/message-reaction/
 * emojis-introduce）确认该文档表格中根本没有 `EYES` 这个 emoji_type
 * （不是租户权限问题，是拼写/枚举本身不存在）；文档表格中确认存在
 * `OneSecond`/`OnIt`/`Get` 三个候选，均已被 leader 用真实飞书 API 实测
 * `code=0` 可用。改用 `OneSecond`（语义最贴近"稍等"，用户明确要的中文
 * 语义）。常量名同步从 `DEFAULT_EYES_EMOJI` 改为 `DEFAULT_PROCESSING_EMOJI`，
 * 避免继续用"EYES"误导后来者以为飞书支持这个值。
 */
const DEFAULT_PROCESSING_EMOJI = "OneSecond";

/**
 * 未绑定用户引导卡片去重窗口（《任务卡》T47 交付物④）——同一
 * `senderImUserId` 在此窗口内重复发消息，只回一次引导卡片，避免刷屏。
 * 比 `IDEMPOTENCY_WINDOW_MS`（10 分钟，`idempotency.ts`）更长：这里防的是
 * "用户没看懂提示反复发消息"的场景，不是网络重试去重，窗口拉长到 1 小时
 * 更符合"别刷屏"的产品意图，同时不阻断用户绑定完成后的正常对话（绑定完成
 * 是另一个 senderImUserId→Member 映射生效的动作，不受本窗口影响）。
 */
const UNBOUND_GUIDANCE_DEDUP_WINDOW_MS = 60 * 60 * 1000;

/** GLM 系统提示词：约束 Bot 的对话风格与工具使用边界（《接口设计》§4.0）。 */
const SYSTEM_PROMPT =
  "你是媒体中心ERP系统的机器人助手「中心助手（ERP）」。用简洁、口语化的中文回复用户，" +
  "不暴露内部字段名/错误码/JSON等技术细节（PRD §7“反馈说人话”）。" +
  "如果用户的请求信息不足以执行，直接用自然语言追问缺失的信息，不要臆造。";

function isReactionCapable(
  adapter: ImChannelAdapter,
): adapter is ImChannelAdapter & Required<Pick<ImChannelAdapter, "addReaction" | "removeReaction">> {
  return typeof adapter.addReaction === "function" && typeof adapter.removeReaction === "function";
}

export interface HandleMessageResult {
  handled: boolean;
  reason?: "duplicate" | "no_member_binding" | "empty_text";
  sessionId?: string;
  replyText?: string;
  /** GLM 本次产出的 `tool_calls` 路由结果（未产出 tool_calls 时为空数组），供测试/审计断言路由是否命中 riskLevel 闸。 */
  toolOutcomes?: ToolCallOutcome[];
  /**
   * `reason==="no_member_binding"` 时，是否真的发出了引导卡片（`false`
   * 表示命中去重窗口、本次跳过发送）——供测试/审计断言"未绑定"分支的
   * 卡片发送与去重两条路径都被正确覆盖。
   */
  guidanceCardSent?: boolean;
}

/**
 * 委托编排钩子（T48b docs/09 §3.4 会话路由）——`OrchestratorService` 不直接
 * 依赖 `DelegationModule`（避免 `BotModule`⇄`DelegationModule` 循环依赖：
 * `DelegationOrchestratorService.handleInitiatorConfirmCardAction()` 需要
 * `this.registry`），改用同 `setCardSink()` 一致的 setter 注入约定，由
 * `bot.module.ts` 装配层负责接线真实的 `DelegationOrchestratorService`
 * 实现（未接线时两个钩子均为 `undefined`，两处调用点均已判空跳过，不影响
 * 既有非委托场景的端到端 loop——`orchestrator.spec.ts` 现有用例不受影响）。
 *
 * W2 返修（`AUDIT-W2-SOL.md` §1 CONFIRMED 绕过）：`bot.module.ts` 把
 * `feishuAdapter`/`wechatAdapter` 两个 `onEvent()` 接到**同一个**
 * `OrchestratorService` 实例、共用同一份已接线的 `delegationHooks`——
 * `handleMessageReceive()` 内两处调用点因此除判空外，还须经
 * `ChannelCapabilityPolicy.isDelegationAllowedForChannel(event.channel)`
 * 前置判断：只读通道（`wechat_personal`）无条件短路，不触达 `delegationHooks`
 * 任何一个方法（委托子系统是独立于 action registry 的写操作入口，不受
 * `filterToolsForChannel()`/`isToolCallAllowed()` 两层 action 闸约束）。
 */
export interface DelegationHooks {
  /**
   * §3.4 会话路由第一判据："发送者是否某 active Delegation 的 target"。
   * 命中则整条消息已被委托收集流处理完毕，`handleMessageReceive()` 直接
   * 返回，不再送 GLM 走正常对话。
   */
  tryRouteAsDelegationTarget(
    event: NormalizedImEvent,
    member: Member,
    adapter: ImChannelAdapter,
  ): Promise<{ handled: boolean }>;
  /**
   * §3.3 步骤①：发起人消息经 GLM(mock) 检测委托意图。命中则外呼/回报已在
   * 钩子内部完成，`handleMessageReceive()` 不再继续送 GLM 走正常对话；
   * 未命中（`isDelegationIntent:false`）则调用方按原逻辑继续。
   */
  handleInitiatorMessage(
    event: NormalizedImEvent,
    member: Member,
    session: ConversationSession,
    adapter: ImChannelAdapter,
  ): Promise<{ isDelegationIntent: boolean }>;
  /**
   * §3.4 会话路由第二判据："发起人在其 initiatorSession 里对回报卡片的按钮
   * 点击（换人/改期/确认落地）→ handleCardAction 路由回对应 Delegation"。
   * `cardActionValue.delegationId` 存在时才应调用本钩子；本方法内部会先判
   * 是否真的携带 `delegationId`，未携带则返回 `handled:false`。
   */
  handleDelegationCardAction(
    event: NormalizedImEvent,
    registry: ActionRegistry,
    adapter: ImChannelAdapter,
  ): Promise<{ handled: boolean }>;
}

/**
 * 高风险确认卡片目标实体回显解析器（红-7 修复，BOT-RISKGATE 卡）——把
 * `targetEntityType`/`targetEntityId` 解析成一段人话摘要（标题/负责人/
 * 状态），充实确认卡片文案，供用户核实"到底要对哪个实体做什么"。同
 * `setCardSink()`/`setDelegationHooks()` 一致的 setter 注入约定：
 * `OrchestratorService` 本身不持有 Task/KnowledgeItem 等业务实体的
 * Repository（避免把具体业务模块的数据访问耦合进编排层），真实实现由
 * `bot.module.ts` 装配注入；未接线时（如既有单元测试）该解析器为
 * `undefined`，`routeToolCalls()` 判空跳过，确认卡片退化为原有纯工具名
 * 文案——不阻断主链路，向后兼容既有测试。
 */
export interface EntitySummaryResolver {
  /**
   * 返回值为 `undefined` 表示"这个 targetEntityType 我不认识/查不到对应
   * 记录"（如实体已被删除、id 是 GLM 幻觉出的假值），调用方据此回退到
   * 纯工具名文案，不抛错阻断确认卡片流程本身。
   */
  resolve(targetEntityType: string, targetEntityId: string): Promise<string | undefined>;
}

/** 单个 `ToolCall` 经风险闸路由后的结果——测试/日志用，不影响端到端回复文案之外的行为。 */
export interface ToolCallOutcome {
  toolName: string;
  riskLevel: "low" | "high" | "unknown";
  routedTo: "dispatchToolCall" | "submitHighRiskAction" | "rejected_unknown_tool";
  deferred: boolean;
  botActionLogId?: string;
  error?: string;
}

@Injectable()
export class OrchestratorService implements BotActionLogPort, ConfirmationCardPort {
  private readonly logger = new Logger(OrchestratorService.name);
  readonly registry = new ActionRegistry();

  /** T48b docs/09 §3.4 会话路由钩子，`bot.module.ts` 接线；见 `DelegationHooks` 头部注释。 */
  private delegationHooks: DelegationHooks | undefined;

  /** 供 `bot.module.ts`/测试注入委托编排钩子（同 `setCardSink()` 一致的装配约定）。 */
  setDelegationHooks(hooks: DelegationHooks): void {
    this.delegationHooks = hooks;
  }

  /** 红-7 修复：高风险确认卡片目标实体回显解析器，见 `EntitySummaryResolver` 头部注释。 */
  private entitySummaryResolver: EntitySummaryResolver | undefined;

  /** 供 `bot.module.ts`/测试注入目标实体摘要解析器（同 `setCardSink()` 一致的装配约定）。 */
  setEntitySummaryResolver(resolver: EntitySummaryResolver): void {
    this.entitySummaryResolver = resolver;
  }

  constructor(
    @InjectRepository(ConversationSession)
    private readonly sessionRepo: Repository<ConversationSession>,
    @InjectRepository(ConversationMessage)
    private readonly messageRepo: Repository<ConversationMessage>,
    @InjectRepository(BotActionLog)
    private readonly actionLogRepo: Repository<BotActionLog>,
    @InjectRepository(ImAccountBinding)
    private readonly imBindingRepo: Repository<ImAccountBinding>,
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    private readonly llmService: LlmService,
    @Optional()
    @Inject(IDEMPOTENCY_STORE)
    private readonly idempotencyStore: IdempotencyStore = new InMemoryIdempotencyStore(),
    @Optional()
    private readonly taskBatchTokenStore?: TaskBatchTokenStore,
    // W2——微信通道 memberId 解析源，见 `resolveMember()` 注释。`@Optional()`
    // 同 `taskBatchTokenStore` 一致的既有降级约定：既有单测未提供该 provider
    // 时不应编译失败/DI 报错，未接线时 `resolveMember()` 对 wechat_personal
    // 事件 fail-closed 返回 null（不误判绑定，见该方法注释），不影响既有
    // 飞书/钉钉/企微全部测试（它们从不触达这个分支）。
    @Optional()
    @InjectRepository(MemberWechatBinding)
    private readonly wechatBindingRepo?: Repository<MemberWechatBinding>,
  ) {}

  // -------------------------------------------------------------------
  // 端到端入口：挂载到 `FeishuAdapter.onEvent()`（`bot.module.ts` 接线）
  // -------------------------------------------------------------------

  /**
   * 处理一条归一化的 `message_receive` 事件——即端到端 loop 的唯一入口。
   * 非 `message_receive` 事件（`card_action`/`contact_user_updated`）由
   * `handleCardAction()` 等其他方法单独处理，不在本方法内分支。
   */
  async handleMessageReceive(
    event: NormalizedImEvent,
    adapter: ImChannelAdapter,
  ): Promise<HandleMessageResult> {
    if (!event.text || event.text.trim() === "") {
      return { handled: false, reason: "empty_text" };
    }

    // 幂等：同一条 messageId 10 分钟窗口内只处理一次（《接口设计》§1.2）。
    if (event.messageId) {
      const claimed = await claimIdempotency(
        this.idempotencyStore,
        "bot:message",
        { messageId: event.messageId },
        event.messageId,
      );
      if (!claimed) {
        this.logger.debug(`[bot] messageId=${event.messageId} 幂等窗口内重复，跳过`);
        return { handled: false, reason: "duplicate" };
      }
    }

    const member = await this.resolveMember(event);
    if (!member) {
      this.logger.warn(
        `[bot] senderImUserId=${event.senderImUserId} 未绑定任何 Member，回引导卡片`,
      );
      const guidanceCardSent = await this.sendUnboundGuidanceCardOnce(event, adapter);
      return { handled: false, reason: "no_member_binding", guidanceCardSent };
    }

    const target: ImTarget = { chatId: event.chatId, imUserId: event.senderImUserId };

    // T48b docs/09 §3.4 会话路由第一判据：发送者是否某 active Delegation 的
    // target？是则整条消息已被委托收集流处理完毕（追问/回报均在钩子内部
    // 完成），不当作全新用户请求继续往下走 GLM 正常对话。放在幂等声明之后
    // （已消费幂等键，不重复处理）、👀 表情反馈之前——委托收集流有自己的
    // 追问卡片语义，不需要通用"处理中"表情。
    //
    // W2 返修（sol+sonnet 对抗审计 `wt\w2\AUDIT-W2-SOL.md` §1 CONFIRMED
    // 绕过）：`ChannelCapabilityPolicy.isDelegationAllowedForChannel()` 前置
    // 判断——委托子系统是独立于 action registry 的写操作入口，此前只判
    // `this.delegationHooks` 是否存在、不看 `event.channel`，微信只读通道
    // 纯关键字即可绕过下方 `filterToolsForChannel()`/`isToolCallAllowed()`
    // 两层闸直接触发 `Delegation` 表写入（或命中真实成员名分支的未捕获
    // Postgres 枚举异常，见该审计报告 §1 证据链）。只读通道（当前唯一值
    // `wechat_personal`）无条件短路两处 `delegationHooks` 调用点，两条
    // 攻击路径均在此处被物理堵住，见 `orchestrator.wechat-channel.spec.ts`
    // [9]/[10] mutation 自证。
    if (
      this.delegationHooks &&
      ChannelCapabilityPolicy.isDelegationAllowedForChannel(event.channel)
    ) {
      const routed = await this.delegationHooks.tryRouteAsDelegationTarget(event, member, adapter);
      if (routed.handled) {
        return { handled: true };
      }
    }

    // ① 立刻回 👀 表情（处理中反馈）。
    let reactionId: string | undefined;
    if (event.messageId && isReactionCapable(adapter)) {
      reactionId = await adapter.addReaction(event.messageId, DEFAULT_PROCESSING_EMOJI);
    }

    try {
      const session = await this.getOrCreateSession(member.id, event.channel);
      await this.appendMessage(session.id, "user", event.text);

      // T48b docs/09 §3.3 步骤①：发起人消息先经 GLM(mock) 检测委托意图
      // （"去找 A 约…"这类结构）。命中则外呼/回报已在钩子内部完成，直接
      // 返回，不再送本次消息去正常 GLM 对话链路（避免委托意图被通用 GLM
      // 误判为普通闲聊）。未命中（`isDelegationIntent:false`）则继续走
      // 原有②③④⑤流程，现状行为完全不变。
      //
      // W2 返修：同上方 `tryRouteAsDelegationTarget()` 调用点一致的
      // `isDelegationAllowedForChannel()` 前置判断——只读通道绝不让消息
      // 文本触达委托意图解析（`parseDelegationIntent()` 纯关键字匹配，
      // 命中就会经 `handleInitiatorMessage()` 写 `Delegation` 表），见
      // `AUDIT-W2-SOL.md` §1。
      if (
        this.delegationHooks &&
        ChannelCapabilityPolicy.isDelegationAllowedForChannel(event.channel)
      ) {
        const initiatorResult = await this.delegationHooks.handleInitiatorMessage(
          event,
          member,
          session,
          adapter,
        );
        if (initiatorResult.isDelegationIntent) {
          return { handled: true, sessionId: session.id };
        }
      }

      // ② 调 GLM 理解意图 + 生成回复。`tools` 传入当前已注册 action 集合
      // 的 JSON Schema（《接口设计》§4.0 第1点不变量），GLM 可能返回纯文本
      // `content`，也可能返回 `toolCalls`（决定调用哪个工具/填什么参数）。
      // W2（docs/16 §4.1"同脑不同权"硬闸）：经 `ChannelCapabilityPolicy`
      // 按 `event.channel` 裁剪——微信通道只拿到只读工具允许清单，飞书/
      // 钉钉/企微/web 不受影响（该方法对非微信通道是恒等函数，见其头部
      // 注释，`orchestrator.spec.ts` 既有全部飞书用例因此不受影响）。
      const history = await this.loadRecentHistory(session.id);
      const tools = ChannelCapabilityPolicy.filterToolsForChannel(event.channel, this.registry);
      const chatResult = await this.llmService.chat(
        [{ role: "system", content: SYSTEM_PROMPT }, ...history],
        {
          fixtureId: "bot-orchestrator-default",
          ...(tools.length > 0 ? { tools } : {}),
        },
      );

      let replyText: string;
      let toolOutcomes: ToolCallOutcome[] | undefined;
      if (chatResult.toolCalls && chatResult.toolCalls.length > 0) {
        // ③b GLM 产出 tool_calls：逐个经 riskLevel 闸路由，不直接信任 GLM
        // 的判断——high 风险绝不调用 action.execute()，只能进确认卡片流程
        // （《接口设计》§4.0 第2/3点不变量，禁止触碰清单第一条判据）。
        toolOutcomes = await this.routeToolCalls(chatResult.toolCalls, {
          sessionId: session.id,
          memberId: member.id,
          chatId: event.chatId,
          imUserId: event.senderImUserId,
          channel: event.channel,
        });
        replyText = this.summarizeToolOutcomes(toolOutcomes);
      } else {
        // ③a GLM 未产出 tool_calls：按纯文本回复处理（现状行为不变）。
        replyText = chatResult.content;
      }

      // ④ send 回复给用户——飞书交互式卡片（《任务卡》T47 交付物①）。
      // `replyText` 仍然是纯文本落库（会话历史/断言口径不变），只是投递
      // 给用户时经 `selectReplyCard()` 包成场景化卡片，让 markdown 真正渲染。
      // W-DELIVERY 返修：经 `deliverCard()` 而非直接 `adapter.sendCard()`
      // ——微信通道下 `sendCard()` 恒不支持，`deliverCard()` 据此自动降级
      // 为纯文本补投，见其头部注释与文件顶部"端到端 loop"步骤④说明。
      const card = this.selectReplyCard(replyText, toolOutcomes);
      await this.deliverCard(target, card, adapter);
      await this.appendMessage(session.id, "bot", replyText);

      return { handled: true, sessionId: session.id, replyText, toolOutcomes };
    } finally {
      // ④ 撤掉 👀 表情——无论上面是否抛错都要尝试撤除，避免留下"处理中"假象。
      if (event.messageId && reactionId && isReactionCapable(adapter)) {
        await adapter.removeReaction(event.messageId, reactionId);
      }
    }
  }

  /**
   * `card_action` 事件路由：确认卡片"确认"/"取消"按钮点击。
   *
   * 双重防线（T28 返修：确认卡片二次交互原子化）：
   * 1. 幂等中间件（本方法入口）：按 `botActionLogId + decision` 声明幂等键，
   *    拦住 IM 平台事件重推/客户端网络重试导致的**完全相同**事件被处理
   *    两次（`idempotency.ts` 原有的 `IdempotencyStore` 此前只挂在
   *    `handleMessageReceive()` 的 messageId 维度，未覆盖 card_action，
   *    是审计发现的缺口之一）。
   * 2. 数据库条件更新（`handleConfirmationDecision()` 内部
   *    `updateIfStatus()`）：即使幂等窗口未命中（如两次点击间隔超过窗口、
   *    或分布式部署下幂等存储不共享等场景），status 条件更新仍是最终的
   *    正确性保证——两者互补而非互相替代，前者是性能优化/快速拒绝，
   *    后者是不可绕过的原子性底线。
   */
  async handleCardAction(event: NormalizedImEvent, adapter?: ImChannelAdapter): Promise<void> {
    const value = event.cardActionValue;

    // T48b docs/09 §3.4 会话路由第二判据："发起人在其 initiatorSession 里
    // 对回报卡片的按钮点击（换人/改期/确认落地）→ handleCardAction 路由回
    // 对应 Delegation"。委托卡片的 `value` 携带 `delegationId`（见
    // `delegation-cards.ts`），与既有确认卡片的 `botActionLogId` 走不同字段，
    // 两者互斥判断，不会误路由。`adapter` 参数新增为可选（向后兼容既有
    // 未传 adapter 的调用点/测试），委托路由需要 adapter 才能回卡片给
    // 双方——未传时降级为不处理委托分支（同其余"未接线"分支的一贯降级
    // 处理方式，不抛错阻断主链路）。
    //
    // W-DELIVERY 顺手收（§9.1 纵深防御，非阻塞 nit）：补一道
    // `ChannelCapabilityPolicy.isDelegationAllowedForChannel(event.channel)`
    // 前置判断，与 `handleMessageReceive()` 内两处 `delegationHooks` 调用点
    // （`tryRouteAsDelegationTarget`/`handleInitiatorMessage`）判断对称。
    // 当前微信通道只接线 `message_receive`（`bot.module.ts` 未注册
    // `card_action` 分支，见其注释），不产生 `card_action` 事件，本分支
    // 对微信通道本就不可达；补上这道判断只是让"委托三处入口判断对称"这条
    // 不变量不依赖接线约定本身，纵深防御而非修复真实可达路径。
    if (
      typeof value?.delegationId === "string" &&
      this.delegationHooks &&
      adapter &&
      ChannelCapabilityPolicy.isDelegationAllowedForChannel(event.channel)
    ) {
      await this.delegationHooks.handleDelegationCardAction(event, this.registry, adapter);
      return;
    }

    const botActionLogId = value?.botActionLogId;
    const decisionRaw = value?.decision;
    if (typeof botActionLogId !== "string" || typeof decisionRaw !== "string") {
      this.logger.warn("[bot] card_action 缺少 botActionLogId/decision，忽略");
      return;
    }
    const decision = decisionRaw === "confirm" ? "confirm" : "cancel";

    const claimed = await claimIdempotency(
      this.idempotencyStore,
      "bot:card_action",
      { botActionLogId, decision },
      `${botActionLogId}:${decision}`,
    );
    if (!claimed) {
      this.logger.debug(
        `[bot] card_action botActionLogId=${botActionLogId} decision=${decision} 幂等窗口内重复，跳过`,
      );
      return;
    }

    const log = await this.actionLogRepo.findOneBy({ id: botActionLogId });
    const action = log ? this.registry.get(log.actionType) : undefined;
    const session = log ? await this.sessionRepo.findOneBy({ id: log.sessionId }) : null;

    await handleConfirmationDecision(
      this,
      action,
      botActionLogId,
      decision,
      {
        sessionId: log?.sessionId ?? "",
        memberId: session?.memberId ?? "",
        senderImUserId: event.senderImUserId,
        args: log?.confirmationPayload ?? {},
      },
    );
  }

  // -------------------------------------------------------------------
  // 批量场景：目标集合 ≥5 直接返回深链（《接口设计》§4.0 第4点）
  // -------------------------------------------------------------------

  /**
   * G48 修复：此前 `generateOneTimeToken()` 只拼字符串、从不落库
   * （doc25 核实：`TaskBatchTokenStore` 建成后仍零消费者），深链 token 因此
   * 永远无法被 `GET /tasks/batch-token`/`POST /tasks/batch-dispatch` 校验
   * 通过。真调 `TaskBatchTokenStore.issueToken()` 落 Redis——
   * `targetIds` 语义即批量派发目标 `taskIds`（本方法当前唯一真实消费方
   * `dispatch_task_invitation` 场景下就是任务 id 集合，见
   * `actions/dispatch-task-invitation.action.ts`）。`taskBatchTokenStore`
   * 未注入时（既有单测未提供该 provider）保留旧的裸字符串生成兜底，不阻断
   * 既有测试，同 `entitySummaryResolver`/`delegationHooks` 未接线时的降级
   * 约定一致。
   */
  async resolveBatchOrDeepLink(
    actionName: string,
    targetIds: string[],
  ): Promise<{ batch: boolean; deepLink?: string }> {
    if (!shouldReturnDeepLink(targetIds.length)) {
      return { batch: false };
    }
    const oneTimeToken = this.taskBatchTokenStore
      ? await this.taskBatchTokenStore.issueToken({ action: "dispatch", taskIds: targetIds })
      : this.generateFallbackToken();
    return { batch: true, deepLink: buildBatchDeepLink(actionName, oneTimeToken) };
  }

  /** 仅在 `taskBatchTokenStore` 未注入（既有单测未提供该 provider）时使用的
   * 裸字符串兜底——不落库，不具备一次性消费语义，生产路径（`bot.module.ts`
   * 已注入真实 store）不会触达这一分支。 */
  private generateFallbackToken(): string {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }

  // -------------------------------------------------------------------
  // GLM `tool_calls` 路由挂载点（T29-T32 具体工具接入本卡框架的唯一入口）：
  // low 风险直接 execute()；high 风险物理上禁止直接 execute()——
  // `assertRequiresConfirmationFlow()` 在此处拦截，强制改走
  // `submitHighRiskAction()`（确认卡片流程）。GLM 本身只产出 `tool_calls`
  // 决定调用哪个工具/填什么参数，不直接触发数据库写入（《接口设计》§4.0
  // 第3点不变量），本方法是"决策"与"执行"之间唯一合法的路由收口。
  // -------------------------------------------------------------------

  async dispatchToolCall(
    actionName: string,
    context: { sessionId: string; memberId: string; args: Record<string, unknown> },
  ): Promise<{ deferred: true; botActionLogId: string } | { deferred: false; result: unknown }> {
    const action = this.registry.get(actionName);
    if (!action) {
      throw new Error(`[bot/orchestrator] 未注册的工具 "${actionName}"，GLM 产出了未知 tool_call`);
    }
    if (action.riskLevel === "high") {
      // 物理禁止直接执行：即使调用方误传 high 风险 action 到本分支，
      // execute() 也不会被调用——直接抛错要求改走确认卡片流程。
      assertRequiresConfirmationFlow(action);
    }
    const result = await action.execute(context);
    return { deferred: false, result };
  }

  // -------------------------------------------------------------------
  // `handleMessageReceive()` 消费 `chatResult.toolCalls` 的路由收口：
  // 逐个 tool_call 先查 riskLevel，high 风险绝不传给 `dispatchToolCall()`/
  // `action.execute()`——直接改走 `submitHighRiskAction()` 转确认卡片；
  // low 风险经 `dispatchToolCall()` 直接执行。`dispatchToolCall()` 内部的
  // `assertRequiresConfirmationFlow()` 守卫依旧保留（纵深防御：即使本方法
  // 的分流逻辑本身有 bug 误把 high 风险传进 `dispatchToolCall()`，
  // 该守卫仍会拒绝执行，不会形成"GLM 说删就删"的绕过路径）。
  // -------------------------------------------------------------------

  private async routeToolCalls(
    toolCalls: NonNullable<Awaited<ReturnType<LlmService["chat"]>>["toolCalls"]>,
    context: {
      sessionId: string;
      memberId: string;
      chatId?: string;
      imUserId?: string;
      channel: NormalizedImEvent["channel"];
    },
  ): Promise<ToolCallOutcome[]> {
    const outcomes: ToolCallOutcome[] = [];
    for (const call of toolCalls) {
      const action = this.registry.get(call.name);
      if (!action) {
        this.logger.warn(`[bot] GLM 产出未注册工具 "${call.name}"，忽略`);
        outcomes.push({
          toolName: call.name,
          riskLevel: "unknown",
          routedTo: "rejected_unknown_tool",
          deferred: false,
          error: `未注册的工具 "${call.name}"`,
        });
        continue;
      }

      // W2 第2层可执行性闸（纵深防御，见 `ChannelCapabilityPolicy
      // .isToolCallAllowed()` 头部注释"不依赖 GLM 不会调用它没看过的工具
      // 这一假设"）：即使某种 provider 实现/幻觉/未来漂移导致 GLM 产出了
      // 一个不在本通道允许清单里的 tool_call，这里仍物理拒绝执行——不管
      // riskLevel 是 low 还是 high，都不给 dispatchToolCall()/
      // submitHighRiskAction() 任何机会。只对 wechat_personal 生效，飞书/
      // 钉钉/企微/web 不受影响（`isToolCallAllowed()` 对非微信通道恒返回
      // true，见其实现）。
      if (!ChannelCapabilityPolicy.isToolCallAllowed(context.channel, call.name, this.registry)) {
        this.logger.warn(
          `[bot] 通道 ${context.channel} 不允许调用工具 "${call.name}"，拒绝执行`,
        );
        outcomes.push({
          toolName: call.name,
          riskLevel: "unknown",
          routedTo: "rejected_unknown_tool",
          deferred: false,
          error: `当前通道不支持工具 "${call.name}"`,
        });
        continue;
      }

      if (action.riskLevel === "high") {
        // high 风险：物理上不给 dispatchToolCall()/execute() 任何机会，
        // 直接走确认卡片流程。
        //
        // 红-7 修复：目标实体 ID 优先用 action 自己声明的
        // `resolveTargetEntityId()`（把领域字段如 taskId/knowledgeItemId
        // 映射为统一 targetEntityId，见 `action-registry.ts` 该方法头部
        // 注释）；未提供时兜底取 `args.targetEntityId`（历史约定字段名，
        // 向后兼容）。拿到 id 后经 `entitySummaryResolver` 查询实体当前
        // 标题/负责人/状态充实确认文案，未接线解析器或查不到实体时优雅
        // 降级为原有纯工具名文案，不阻断确认卡片流程本身。
        const targetEntityId =
          action.resolveTargetEntityId?.(call.arguments) ??
          (typeof call.arguments.targetEntityId === "string"
            ? call.arguments.targetEntityId
            : "");
        const entitySummary = this.entitySummaryResolver
          ? await this.entitySummaryResolver.resolve(action.targetEntityType, targetEntityId)
          : undefined;
        const summary = entitySummary
          ? `是否确认执行「${call.name}」？\n${entitySummary}`
          : `是否确认执行「${call.name}」？`;
        const log = await this.submitHighRiskAction({
          sessionId: context.sessionId,
          actionName: call.name,
          targetEntityId,
          summary,
          chatId: context.chatId,
          imUserId: context.imUserId,
          args: call.arguments,
        });
        outcomes.push({
          toolName: call.name,
          riskLevel: "high",
          routedTo: "submitHighRiskAction",
          deferred: true,
          botActionLogId: log.id,
        });
        continue;
      }

      // low 风险：经 dispatchToolCall() 直接执行（内部仍有 riskLevel 守卫兜底）。
      const outcome = await this.dispatchToolCall(call.name, {
        sessionId: context.sessionId,
        memberId: context.memberId,
        args: call.arguments,
      });
      outcomes.push({
        toolName: call.name,
        riskLevel: "low",
        routedTo: "dispatchToolCall",
        deferred: outcome.deferred,
      });
    }
    return outcomes;
  }

  /** 把 `routeToolCalls()` 的结果转译为对用户的自然语言回复（PRD §7"反馈说人话"，不暴露内部字段名）。 */
  private summarizeToolOutcomes(outcomes: ToolCallOutcome[]): string {
    if (outcomes.length === 0) {
      return "好的，我明白了。";
    }
    const parts = outcomes.map((outcome) => {
      if (outcome.routedTo === "rejected_unknown_tool") {
        return "这个操作我暂时还不支持，换个说法或联系管理员吧。";
      }
      if (outcome.deferred) {
        return "这是个重要操作，我已经发送确认卡片给你，请确认后再执行。";
      }
      return "已经帮你处理好了。";
    });
    return parts.join(" ");
  }

  /**
   * 场景化选择回复卡片形态（《任务卡》T47 交付物①，用户明确要求"卡片按
   * 场景适当出现，不滥用"）：
   * - GLM 未产出 `tool_calls`，或产出的 `tool_calls` 里没有一个是"已识别
   *   的已注册工具"（例如 GLM 幻觉出一个未注册工具名，`routedTo ===
   *   "rejected_unknown_tool"`）→ 轻量卡片：一个 markdown 元素包住
   *   `replyText`，只为让 `**加粗**` 等 GLM 常用 markdown 语法真正渲染，
   *   不额外堆砌结构化字段/按钮。未识别工具场景刻意不落 `fields`——
   *   `toolName` 是内部工具注册名，直接展示等于把内部实现细节泄露给用户
   *   （PRD §7"反馈说人话，不暴露内部字段名"，`orchestrator.spec.ts` [11]
   *   锚定了这条判据：断言回复文案里不出现被拒绝的工具名）。
   * - 至少有一个 `tool_calls` 命中已注册工具（建任务/查询/需确认等结构化、
   *   可能需要用户决策的场景）→ 富卡片：`summary` 放这次回复的自然语言
   *   概述，`fields` 逐条列出已识别工具的名称与路由结果（已处理/待确认），
   *   让用户一眼看清"刚才发生了什么"。未识别的工具调用仍计入 `summary`
   *   文案（`summarizeToolOutcomes()` 已经把它转译成"暂不支持"这句不含
   *   工具名的自然语言），只是不在 `fields` 里单独起一行暴露其工具名。
   *   （高风险 action 的"确认/取消"按钮走独立的 `submitForConfirmation()`
   *   → `sendConfirmationCard()` 流程单独发一张卡片，不在这里重复放按钮。）
   */
  private selectReplyCard(replyText: string, toolOutcomes: ToolCallOutcome[] | undefined) {
    const recognized = (toolOutcomes ?? []).filter(
      (outcome) => outcome.routedTo !== "rejected_unknown_tool",
    );
    if (recognized.length === 0) {
      return buildLightweightReplyCard({ markdownText: replyText });
    }
    const fields: CardField[] = recognized.map((outcome) => ({
      label: outcome.toolName,
      value: outcome.deferred ? "待你确认" : "已处理",
    }));
    return buildStructuredCard({
      title: "处理结果",
      template: "blue",
      summary: replyText,
      fields,
    });
  }

  /**
   * 未绑定用户引导卡片（《任务卡》T47 交付物④）——同一 `senderImUserId`
   * 在 `UNBOUND_GUIDANCE_DEDUP_WINDOW_MS` 窗口内只发一次，避免用户没看懂
   * 提示反复发消息导致刷屏。复用 `idempotency.ts` 同一套
   * `claimIdempotency()` 机制，`scope` 与 `bot:message`/`bot:card_action`
   * 区分开，互不干扰。缺 `senderImUserId` 时静默跳过，不抛错阻断主流程。
   *
   * W-DELIVERY 返修：经 `deliverCard()` 而非直接 `adapter.sendCard()`——
   * 微信陌生用户（未绑定）发消息命中本方法，`sendCard()` 在微信通道下
   * 恒 `UNSUPPORTED_CHANNEL_CAPABILITY`，此前引导卡片同主回复卡片一样
   * 会静默丢失，微信陌生用户完全收不到"请先绑定"的提示——同一缺口，
   * 同一份 `deliverCard()` 修复一并覆盖。
   */
  private async sendUnboundGuidanceCardOnce(
    event: NormalizedImEvent,
    adapter: ImChannelAdapter,
  ): Promise<boolean> {
    if (!event.senderImUserId) {
      return false;
    }
    const claimed = await claimIdempotency(
      this.idempotencyStore,
      "bot:unbound_guidance",
      { senderImUserId: event.senderImUserId },
      event.senderImUserId,
      UNBOUND_GUIDANCE_DEDUP_WINDOW_MS,
    );
    if (!claimed) {
      this.logger.debug(
        `[bot] senderImUserId=${event.senderImUserId} 未绑定引导卡片去重窗口内重复，跳过`,
      );
      return false;
    }
    const target: ImTarget = { chatId: event.chatId, imUserId: event.senderImUserId };
    await this.deliverCard(target, buildUnboundGuidanceCard(), adapter);
    return true;
  }

  /**
   * W-DELIVERY 返修（sol 对抗复审 `AUDIT-W2-RETURNFIX-SOL.md` §5/§9
   * CONFIRMED）——微信通道回复送达缺口的统一投递入口，本文件内全部
   * `sendCard()` 调用点（步骤④主回复 + 未绑定引导卡片）都必须经此方法，
   * 不得再直接调 `adapter.sendCard()`（`sendConfirmationCard()` 的
   * `pendingCardSink` 不在本方法覆盖范围——`bot.module.ts` 把它硬编码接到
   * `feishuAdapter.sendCard()`，高风险确认卡片流程在微信只读通道下本就
   * 不可达，见 `channel-capability-policy.ts` 只读闸，不需要本方法介入）。
   *
   * `docs/26-W微信实现卡集.md:205` 要求 adapter 层"若微信不支持卡片，需
   * 明确降级或抛不支持错误，二选一"——`WechatAdapter` 选了"抛不支持
   * 错误"这一半（`sendCard()` 恒返回 `errorCode:
   * "UNSUPPORTED_CHANNEL_CAPABILITY"`，不静默伪造成功），本方法补上
   * orchestrator 层"检测到不支持就退化为纯文本"另一半——两半合起来才是
   * 完整的"二选一"闭环，此前只有前一半落地，后一半始终缺失，是微信通道
   * 用户收不到任何回复的直接原因。
   *
   * 只在 `errorCode` 精确等于该哨兵值时触发降级：飞书 `sendRaw()` 失败时
   * `errorCode` 是数字字符串（如 `"9499"`，见 `feishu.adapter.ts`
   * `sendRaw()`），不会与该哨兵值撞车，飞书通道对本方法因此零感知
   * ——`sendCard()` 成功路径完全不变，失败路径（真实网络错误等）也不会
   * 被本方法误吞掉降级重发（那种失败不该伪装成"已经降级送达"）。
   */
  private async deliverCard(
    target: ImTarget,
    card: CardPayload,
    adapter: ImChannelAdapter,
  ): Promise<void> {
    const result = await adapter.sendCard(target, card);
    if (result.success === false && result.errorCode === "UNSUPPORTED_CHANNEL_CAPABILITY") {
      await adapter.sendMessage(target, { text: cardToPlainText(card) });
    }
  }

  // -------------------------------------------------------------------
  // 高风险确认卡片提交（供 T29-T32 具体工具调用；本卡本身不注册业务工具，
  // 只暴露该入口给未来工具实现使用）
  // -------------------------------------------------------------------

  async submitHighRiskAction(params: {
    sessionId: string;
    actionName: string;
    targetEntityId: string;
    summary: string;
    chatId?: string;
    imUserId?: string;
    args?: Record<string, unknown>;
  }): Promise<BotActionLog> {
    const action = this.registry.get(params.actionName);
    if (!action || action.riskLevel !== "high") {
      throw new Error(
        `[bot/orchestrator] "${params.actionName}" 不是已注册的 high 风险 action，无法走确认卡片流程`,
      );
    }
    return submitForConfirmation(this, this, {
      sessionId: params.sessionId,
      action,
      targetEntityId: params.targetEntityId,
      summary: params.summary,
      chatId: params.chatId,
      imUserId: params.imUserId,
      confirmationPayload: params.args ?? {},
      confirmationPayloadFingerprint: action.confirmationPayloadFingerprint?.(params.args ?? {}),
    });
  }

  // -------------------------------------------------------------------
  // BotActionLogPort 实现（供 confirmation-flow.ts 消费）
  // -------------------------------------------------------------------

  async create(input: {
    sessionId: string;
    actionType: string;
    riskLevel: "low" | "high";
    targetEntityType: string;
    targetEntityId: string;
    requiresConfirmation: boolean;
    status: BotActionLog["status"];
    rollbackAvailable: boolean;
    confirmationPayload?: Record<string, unknown> | null;
    confirmationPayloadFingerprint?: string | null;
  }): Promise<BotActionLog> {
    const entity = this.actionLogRepo.create(input);
    return this.actionLogRepo.save(entity);
  }

  async findById(id: string): Promise<BotActionLog | null> {
    return this.actionLogRepo.findOneBy({ id });
  }

  async update(id: string, patch: BotActionLogPatch): Promise<void> {
    await this.actionLogRepo.update({ id }, patch);
  }

  /**
   * 条件更新（T28 返修：确认卡片二次交互原子化）——`WHERE id=:id AND
   * status=:expectedStatus` 是数据库层面的原子操作，`TypeORM
   * Repository.update()` 传入包含 `status` 的 criteria 对象会被编译成
   * 单条 `UPDATE ... WHERE "id"=$1 AND "status"=$2` SQL，PostgreSQL
   * 保证同一行上的并发 `UPDATE` 语句串行执行——两个并发调用中只有一个
   * 能读到 `affected>0`，另一个必然读到 0（此时该行要么已被第一个请求
   * 改成别的 status，要么本来就不是 expectedStatus），从根源上消除
   * `confirmation-flow.ts` 原有"读-判断-写"三步式 check-then-act 之间的
   * 竞态窗口（原实现 `update({id}, patch)` 的 WHERE 只有 id，不含 status
   * 条件，无法防止并发双击重复执行）。
   */
  async updateIfStatus(
    id: string,
    expectedStatus: BotActionLog["status"],
    patch: BotActionLogPatch,
  ): Promise<boolean> {
    const result = await this.actionLogRepo.update({ id, status: expectedStatus }, patch);
    return (result.affected ?? 0) > 0;
  }

  // -------------------------------------------------------------------
  // ConfirmationCardPort 实现：渲染确认卡片并通过 IM 发送。
  // 本 service 自身不持有 `chatId→adapter` 的路由上下文（`handleMessageReceive()`
  // 的 `adapter` 是逐次调用传入的，不是常驻依赖），所以投递逻辑通过
  // `setCardSink()` 由装配层（`bot.module.ts`）注入——`bot.module.ts` 已
  // 接线为 `buildConfirmationCard()`（`bot-reply-card.ts`，《任务卡》T47）
  // + `FeishuAdapter.sendCard()` 的真实实现；本文件保留"未接线时 WARN 不
  // 抛错"的兜底，供未接线场景（如某些单元测试）不因此崩溃。
  // -------------------------------------------------------------------

  private pendingCardSink: ((params: {
    chatId?: string;
    imUserId?: string;
    botActionLogId: string;
    actionName: string;
    summary: string;
  }) => Promise<void>) | undefined;

  /** 供 `bot.module.ts`/测试注入真实卡片投递逻辑（如接 `ImChannelAdapter.sendCard`）。 */
  setCardSink(
    sink: (params: {
      chatId?: string;
      imUserId?: string;
      botActionLogId: string;
      actionName: string;
      summary: string;
    }) => Promise<void>,
  ): void {
    this.pendingCardSink = sink;
  }

  async sendConfirmationCard(params: {
    chatId?: string;
    imUserId?: string;
    botActionLogId: string;
    actionName: string;
    summary: string;
  }): Promise<void> {
    if (this.pendingCardSink) {
      await this.pendingCardSink(params);
      return;
    }
    this.logger.warn(
      `[bot] 未接线 cardSink，确认卡片未真正投递（botActionLogId=${params.botActionLogId}）`,
    );
  }

  // -------------------------------------------------------------------
  // 私有辅助
  // -------------------------------------------------------------------

  /**
   * W2 核实结论（`DELIVERY-W2.md`"前置核实"一节）：本方法此前只查
   * `ImAccountBinding`（飞书/钉钉/企微三值闭集，见该实体 `imChannel` 枚举），
   * 微信个人号绑定不落在这张表——W1 明确"不复用 ImAccountBinding，微信绑定
   * 走独立 `MemberWechatBinding` 实体"（trap-5 纪律延续，见该实体头部
   * 注释）。`wechat_personal` 事件此前会落进下方 `imBindingRepo.findOne()`
   * 分支且必然查不到（该表从无 `imChannel='wechat_personal'` 的行），
   * 静默返回 null——微信通道消息此前实际上全部会被当作"未绑定"丢弃，
   * 这是本卡新增分流查询的直接动因，不是可选优化。
   *
   * R9 锚点：`memberId` 全程只服务端解析（这里 + `MemberWechatBinding`
   * 反查），绝不接受消息内容/`event` 其余字段之外的任何输入影响该判断
   * ——`wechatUserId` 来自 `WechatLongpollWorkerService` 已认证的长轮询
   * 结果（`message.fromUserId`，协议层返回，非消息文本可篡改），且必须
   * `status:'ACTIVE'`（已解绑/历史行不解析出身份，fail-closed）。
   */
  private async resolveMember(event: NormalizedImEvent): Promise<Member | null> {
    if (!event.senderImUserId) {
      return null;
    }

    if (event.channel === "wechat_personal") {
      // `wechatBindingRepo` 未接线（如既有未提供该 provider 的单测）时
      // fail-closed 返回 null，不误判绑定——同 `@Optional()` 降级约定
      // 一贯做法（见构造函数参数注释）。
      if (!this.wechatBindingRepo) {
        return null;
      }
      const wechatBinding = await this.wechatBindingRepo.findOne({
        where: { wechatUserId: event.senderImUserId, status: "ACTIVE" },
      });
      if (!wechatBinding) {
        return null;
      }
      return this.memberRepo.findOneBy({ id: wechatBinding.memberId });
    }

    // 显式按 `memberId` 二次查询而非依赖 `binding.member` 关系是否已被
    // TypeORM eager-load——`findOne` 未声明 `relations: ["member"]` 时
    // 该字段不保证被填充，显式二次查询是更健壮的写法（同时天然兼容
    // 测试用的 fake repo，其 `findOne` 不模拟关系自动加载）。
    const binding = await this.imBindingRepo.findOne({
      where: { imChannel: event.channel as ImAccountBinding["imChannel"], imUserId: event.senderImUserId },
    });
    if (!binding) {
      return null;
    }
    return this.memberRepo.findOneBy({ id: binding.memberId });
  }

  /**
   * B 的常规对话取/建会话入口。安全修复（跨用户委托会话注入漏洞，
   * 2026-07-17，见 `conversation-session.entity.ts` `originatedFrom` 头部
   * 注释 + `DELIVERY-SEC-INJECT.md`）：`where`/`create()` 均显式限定
   * `originatedFrom:'direct'`——委托编排（`delegation-orchestrator.service.ts
   * .getOrCreateSessionForMember()`）建的会话恒为 `originatedFrom:'delegation'`，
   * 本方法绝不会挑中/复用那条会话，B 的常规对话与"A 通过委托流程写进 B
   * 会话里的文本"物理隔离，不依赖 `resolvedAt` 是否被正确维护。
   */
  private async getOrCreateSession(
    memberId: string,
    channel: NormalizedImEvent["channel"],
  ): Promise<ConversationSession> {
    const existing = await this.sessionRepo.findOne({
      where: {
        memberId,
        imChannel: channel as ConversationImChannel,
        resolvedAt: IsNull(),
        originatedFrom: "direct",
      },
      order: { createdAt: "DESC" },
    });
    if (existing) {
      return existing;
    }
    const created = this.sessionRepo.create({
      memberId,
      imChannel: channel as ConversationImChannel,
      intentCategory: "other" as ConversationIntentCategory,
      roundCount: 0,
      escalatedToWebForm: false,
      originatedFrom: "direct",
    });
    return this.sessionRepo.save(created);
  }

  private async appendMessage(
    sessionId: string,
    sender: "user" | "bot",
    text: string,
  ): Promise<void> {
    const entity = this.messageRepo.create({
      sessionId,
      sender,
      contentType: "text",
      rawText: text,
    });
    await this.messageRepo.save(entity);
  }

  /** 追问轮数自增（`request_missing_info` 语义，T29 实装；本卡先提供底座方法）。 */
  async incrementRoundCount(sessionId: string): Promise<{ roundCount: number; escalated: boolean }> {
    const session = await this.sessionRepo.findOneBy({ id: sessionId });
    if (!session) {
      throw new Error(`[bot/orchestrator] session ${sessionId} 不存在`);
    }
    const roundCount = session.roundCount + 1;
    const escalated = roundCount >= MAX_ROUND_COUNT_BEFORE_ESCALATION;
    await this.sessionRepo.update(
      { id: sessionId },
      { roundCount, escalatedToWebForm: escalated || session.escalatedToWebForm },
    );
    return { roundCount, escalated };
  }

  /**
   * 安全修复（B→A 跨用户委托注入，2026-07-18，见 `DELIVERY-G50-B2A.md`，
   * G50 委托注入修复补审 sol+sonnet CONFIRMED 的漏网向量 + 次要发现）。
   *
   * ① `contentType==='forwarded_message'` 整条排除：该值专用于标记"非本
   * 会话参与者自己当场所述、由系统转发的外部内容"（目前唯一写入点是
   * `delegation-orchestrator.service.ts.handleTargetResponse()`，把委托
   * 目标 B 的回复转述进发起人 A 的 direct 会话）——这类内容绝不能作为
   * `role:'assistant'`（GLM 会当成自己已确认的历史事实/自身承诺，可信度
   * 最高）或 `role:'user'`（当前对话者的直接指令）送进 GLM messages 数组，
   * 二者都会被赋予远高于"外部第三方转述"应有的可信度，构成跨用户提示词
   * 注入的结构性温床。整条排除而非改頭换面塞给某个角色——`ChatMessage`
   * 的 `ChatRole` 只有 `system`/`user`/`assistant` 三值，`system` 语义上
   * 通常比 `assistant` 更具指令权威，包装成 system 角色风险更大，不是
   * 更安全的选择。消息本身仍落库（`appendMessage` 侧不变，不受本方法影响），
   * 不是简单丢弃——A 已经、且始终会经 `buildDelegationConfirmCard`/
   * `buildDelegationCompletedCard` 卡片收到委托结果，本过滤只影响是否回灌
   * 进 LLM 上下文。
   *
   * ② fail-closed 白名单：此前 `m.sender === "user" ? "user" : "assistant"`
   * 对任何非 `"user"` 的 `sender` 一律升格为可信 `"assistant"`（fail-open）
   * ——`sender` 目前 DB 枚举只有 `"user"`/`"bot"` 两值，本条尚未被实际触发
   * 过，但一旦未来新增 sender 类型却忘记同步改这里，会静默继承最高信任
   * 级别。改为显式白名单：只有已知的 `"user"`/`"bot"` 才映射角色，未知值
   * 一律排除（不进 GLM 上下文），不默认给可信角色。
   */
  private async loadRecentHistory(sessionId: string): Promise<ChatMessage[]> {
    const messages = await this.messageRepo.find({
      where: { sessionId },
      order: { createdAt: "ASC" },
    });
    return messages
      .filter((m) => m.rawText !== null)
      .filter((m) => m.contentType !== "forwarded_message")
      .filter((m) => m.sender === "user" || m.sender === "bot")
      .map((m) => ({
        role: m.sender === "user" ? ("user" as const) : ("assistant" as const),
        content: m.rawText ?? "",
      }));
  }
}
