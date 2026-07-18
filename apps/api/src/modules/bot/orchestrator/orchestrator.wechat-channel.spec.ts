// `orchestrator.wechat-channel.spec.ts` — W2（docs/26 §5 生活化只读接入
// 大脑）微信通道接线的编排层集成测试，覆盖任务书要求的三项 mutation 硬门：
//
// [1] resolveMember 微信分支：ACTIVE 绑定正确解析到 Member
// [2] resolveMember 微信分支 fail-closed：无绑定/REVOKED 绑定 → 不解析身份，
//     走既有"未绑定"引导路径（不会误建会话/误路由到别的 Member）
// [3] 只读闸（第2层执行闸，纵深防御）：即使 GLM(mock stub) 产出了一个写
//     操作 tool_call（模拟幻觉/被诱导绕过第1层 schema 裁剪），微信通道下
//     仍被物理拒绝执行——write action 的 execute() 从未被调用
// [4] 只读闸正向：允许清单内的只读工具（query_data）在微信通道正常执行
// [5]-[7] 通道隔离硬门：两个不同微信成员 A/B 各自发消息 → 各自独立
//     session、彼此的会话历史/工具执行结果不出现在对方的会话里
// [8] 回归：飞书通道行为不受任何影响（同一份 registry，同一次
//     handleMessageReceive 调用路径）
// [9]-[10] W2 返修（sol+sonnet 对抗审计 `wt\w2\AUDIT-W2-SOL.md` §1
//     CONFIRMED 绕过）：委托子系统（T48b `delegationHooks`）此前在
//     `ChannelCapabilityPolicy` 两层闸生效之前无条件调用，微信只读通道纯
//     关键字即可绕过只读闸写 `Delegation` 表（或命中真实成员名分支触发
//     未捕获 Postgres 枚举异常）——本文件其余用例的 `buildOrchestrator()`
//     从不调用 `setDelegationHooks()`（`this.delegationHooks` 恒
//     `undefined`），与生产环境（`bot.module.ts` 已接线）行为不同，这正是
//     该漏洞在既有测试里"看起来只读闸闭合"但实际不闭合的根因。[9]/[10]
//     补一个真实接线 `DelegationOrchestratorService`（同 `bot.module.ts
//     .onModuleInit()` 一致的 `setDelegationHooks()` 装配方式）的
//     微信通道 harness，坐实返修后委托钩子对微信通道恒不可达。
//
// mutation 自证操作记录（双向证据，详见 `DELIVERY-W2.md`/`DELIVERY-W2
// -RETURNFIX.md`）：
//   E. 掏空 `resolveMember()` 微信分支的 `status: "ACTIVE"` 过滤条件
//      （改成不带 status 条件查询）→ [2] 变红（REVOKED 绑定也能解析出身份）
//   F. 掏空 `getOrCreateSession()` 的 `memberId` 限定（如误用同一个
//      chatId/imChannel 复用条件而非 memberId）→ [5]-[7] 隔离测试变红
//      （B 会在 A 的会话里看到自己的消息，或反之）
//   G. 掏空 `routeToolCalls()` 里 `isToolCallAllowed()` 那道判断
//      （删掉该 if 块）→ [3] 变红（write action 的 execute() 被真实调用）
//   H. 掏空 `handleMessageReceive()` 两处 `ChannelCapabilityPolicy
//      .isDelegationAllowedForChannel(event.channel)` 判断（还原成裸
//      `if (this.delegationHooks) {`）→ [9]/[10] 变红（微信通道委托触发词
//      消息真实触发 `delegationHooks`、写入 `Delegation` 表）
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";

import { OrchestratorService } from "./orchestrator.service";
import type { AnyBotAction } from "./action-registry";

import { LlmService } from "../../llm/llm.service";
import { MockProvider } from "../../llm/providers/mock.provider";
import { ReplayProvider } from "../../llm/providers/replay.provider";
import { GlmProvider } from "../../llm/providers/glm.provider";
import type { ChatMessage, ChatOptions, ChatResult } from "../../llm/llm.provider.interface";

import { Member } from "../../org/entities/member.entity";
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
import { ConversationSession } from "../entities/conversation-session.entity";
import { ConversationMessage } from "../entities/conversation-message.entity";
import { BotActionLog } from "../entities/bot-action-log.entity";
import { MemberWechatBinding } from "../../im-gateway/wechat/entities/member-wechat-binding.entity";

// [9]-[10] W2 返修 mutation 自证——真实接线 DelegationOrchestratorService，
// 同 `delegation-orchestration.spec.ts` buildHarness() 一致的装配依赖面。
import { Delegation } from "../delegation/entities/delegation.entity";
import { DelegationService } from "../delegation/delegation.service";
import { DelegationOrchestratorService } from "../delegation/delegation-orchestrator.service";
import { DelegationNotifyOutcomeAction } from "../delegation/delegation-notify-outcome.action";

import { FakeBotDb, makeFakeRepo } from "../test-support/fake-bot-db";
import type { ImChannelAdapter, NormalizedImEvent } from "../../im-gateway/im-channel-adapter.interface";

// ---------------------------------------------------------------------
// 测试夹具
// ---------------------------------------------------------------------

function makeMember(overrides: Partial<Member> = {}): Member {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    name: "测试成员",
    studentId: `S-${id.slice(0, 8)}`,
    grade: "2024",
    major: null,
    phone: `138${id.replace(/-/g, "").slice(0, 8)}`,
    email: `${id.slice(0, 8)}@example.com`,
    department: "video",
    baseRole: "staff",
    status: "active",
    authProvider: "invite_code",
    passwordHash: null,
    departedAt: null,
    retentionArchivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Member;
}

function makeWechatBinding(overrides: Partial<MemberWechatBinding> = {}): MemberWechatBinding {
  return {
    id: randomUUID(),
    memberId: overrides.memberId ?? randomUUID(),
    wechatUserId: `wx_${randomUUID().slice(0, 8)}@im.wechat`,
    botTokenCiphertext: "encrypted-placeholder",
    apiBaseUrl: null,
    status: "ACTIVE",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as MemberWechatBinding;
}

function makeFakeAdapter(): ImChannelAdapter & {
  sentCards: { target: unknown; card: Record<string, unknown> }[];
  sentMessages: { target: unknown; text: string }[];
} {
  const sentCards: { target: unknown; card: Record<string, unknown> }[] = [];
  const sentMessages: { target: unknown; text: string }[] = [];
  return {
    sentCards,
    sentMessages,
    async sendMessage(target, payload) {
      sentMessages.push({ target, text: payload.text });
      return { success: true };
    },
    async sendCard(target, payload) {
      sentCards.push({ target, card: payload.card });
      return { success: true };
    },
    onEvent() {},
    verifySignature() {
      return true;
    },
  };
}

/**
 * W-DELIVERY 返修（sol 对抗复审 `AUDIT-W2-RETURNFIX-SOL.md` §5/§9
 * CONFIRMED）——真实 `WechatAdapter.sendCard()` 语义的桩件（对照
 * `wechat.adapter.ts:138-140`）：微信协议无富交互卡片，`sendCard()` **恒**
 * 返回 `{success:false, errorCode:"UNSUPPORTED_CHANNEL_CAPABILITY"}`，
 * 不像上方 `makeFakeAdapter()` 那样恒 `success:true`——那个假件正是
 * 让"微信用户永远收不到回复"这个 bug 在既有测试里长期不可见的根因（本文件
 * [1]-[10] 全部用例只断言"卡片内容被构造出来/被 push 进 sentCards"，从不
 * 断言"卡片真的被送达"）。本桩件的 `sendMessage()` 如实记录收到的文本，
 * 供下方描述块断言"orchestrator 检测到 sendCard 失败后，真的把卡片内容
 * 降级为纯文本经 sendMessage 补投，且文本里包含真实处理结果，不是空壳"。
 */
function makeWechatRealisticAdapter(): ImChannelAdapter & {
  sendCardCalls: { target: unknown; card: Record<string, unknown> }[];
  sentMessages: { target: unknown; text: string }[];
} {
  const sendCardCalls: { target: unknown; card: Record<string, unknown> }[] = [];
  const sentMessages: { target: unknown; text: string }[] = [];
  return {
    sendCardCalls,
    sentMessages,
    async sendMessage(target, payload) {
      sentMessages.push({ target, text: payload.text });
      return { success: true, errorCode: "ACCEPTED_NO_DELIVERY_CONFIRMATION" };
    },
    async sendCard(target, payload) {
      sendCardCalls.push({ target, card: payload.card });
      // 真实 WechatAdapter.sendCard() 语义：微信协议无富交互卡片，明确
      // 返回不支持，不静默降级、不伪造成功（见该 adapter 头部注释）。
      return { success: false, errorCode: "UNSUPPORTED_CHANNEL_CAPABILITY" };
    },
    onEvent() {},
    verifySignature() {
      return true;
    },
  };
}

function makeWechatMessageEvent(overrides: Partial<NormalizedImEvent> = {}): NormalizedImEvent {
  return {
    channel: "wechat_personal",
    eventType: "message_receive",
    eventId: `ev_${randomUUID().slice(0, 8)}`,
    occurredAt: new Date(),
    messageId: `wm_${randomUUID().slice(0, 8)}`,
    senderImUserId: `wx_${randomUUID().slice(0, 8)}@im.wechat`,
    text: "查一下我的任务",
    ...overrides,
  };
}

async function buildOrchestrator(
  db: FakeBotDb,
  llmServiceOverride?: Pick<LlmService, "chat">,
): Promise<OrchestratorService> {
  const moduleRef = await Test.createTestingModule({
    providers: [
      OrchestratorService,
      llmServiceOverride ? { provide: LlmService, useValue: llmServiceOverride } : LlmService,
      MockProvider,
      ReplayProvider,
      GlmProvider,
      { provide: getRepositoryToken(ConversationSession), useValue: makeFakeRepo(db.sessions) },
      { provide: getRepositoryToken(ConversationMessage), useValue: makeFakeRepo(db.messages) },
      { provide: getRepositoryToken(BotActionLog), useValue: makeFakeRepo(db.actionLogs) },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(ImAccountBinding), useValue: makeFakeRepo(db.imAccountBindings) },
      { provide: getRepositoryToken(MemberWechatBinding), useValue: makeFakeRepo(db.wechatBindings) },
    ],
  }).compile();
  return moduleRef.get(OrchestratorService);
}

/** 固定返回一个 tool_call 的 LlmService 桩件（不消耗真实 GLM 配额，直接
 * 模拟"GLM 产出了这个 tool_call"这一结果，供本文件断言路由行为）。 */
function makeFixedToolCallLlm(toolName: string, args: Record<string, unknown> = {}): Pick<LlmService, "chat"> {
  return {
    async chat(_messages: ChatMessage[], _options?: ChatOptions): Promise<ChatResult> {
      return {
        content: "",
        model: "stub",
        provider: "mock",
        toolCalls: [{ id: `call_${randomUUID().slice(0, 8)}`, name: toolName, arguments: args }],
      };
    },
  };
}

describe("OrchestratorService（W2 微信通道接线）", () => {
  // ---------------------------------------------------------------------
  // [1]-[2] resolveMember 微信分支
  // ---------------------------------------------------------------------

  it("[1] ACTIVE 微信绑定正确解析到对应 Member，消息被正常处理", async () => {
    const db = new FakeBotDb();
    const member = makeMember();
    db.members.push(member);
    const binding = makeWechatBinding({ memberId: member.id });
    db.wechatBindings.push(binding);
    const orchestrator = await buildOrchestrator(db);
    const adapter = makeFakeAdapter();

    const event = makeWechatMessageEvent({ senderImUserId: binding.wechatUserId });
    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.handled).toBe(true);
    expect(result.reason).not.toBe("no_member_binding");
    const session = db.sessions.find((s) => s.id === result.sessionId);
    expect(session?.memberId).toBe(member.id);
    expect(session?.imChannel).toBe("wechat_personal");
  });

  it("[2] fail-closed：无绑定的微信用户 → 不解析出任何身份，走未绑定引导路径", async () => {
    const db = new FakeBotDb();
    const orchestrator = await buildOrchestrator(db);
    const adapter = makeFakeAdapter();

    const event = makeWechatMessageEvent({ senderImUserId: "wx_stranger@im.wechat" });
    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.reason).toBe("no_member_binding");
    expect(db.sessions).toHaveLength(0);
  });

  it("[2b] fail-closed：REVOKED 绑定不解析出身份（不是“曾经绑过就一直有效”）", async () => {
    const db = new FakeBotDb();
    const member = makeMember();
    db.members.push(member);
    const revokedBinding = makeWechatBinding({ memberId: member.id, status: "REVOKED" });
    db.wechatBindings.push(revokedBinding);
    const orchestrator = await buildOrchestrator(db);
    const adapter = makeFakeAdapter();

    const event = makeWechatMessageEvent({ senderImUserId: revokedBinding.wechatUserId });
    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.reason).toBe("no_member_binding");
    expect(db.sessions).toHaveLength(0);
  });

  // ---------------------------------------------------------------------
  // [3]-[4] 只读闸（第2层执行闸）
  // ---------------------------------------------------------------------

  it("[3] 只读闸硬门：GLM(桩件模拟幻觉) 产出写操作 tool_call，微信通道下被物理拒绝执行", async () => {
    const db = new FakeBotDb();
    const member = makeMember();
    db.members.push(member);
    const binding = makeWechatBinding({ memberId: member.id });
    db.wechatBindings.push(binding);

    // 模拟"GLM 产出了一个不该看到、但仍然产出了的写操作 tool_call"
    // （现实中真实 GLM function-calling 受 schema 约束几乎不会发生，但
    // mock/replay provider、被提示词注入诱导等场景不能排除——本测试直接
    // 用桩件模拟这个最坏情况，验证第2层执行闸独立生效，不依赖"GLM 不会
    // 调用它没看过的工具"这一假设）。
    const executeSpy = jest.fn(async () => ({ taskId: "should-never-run" }));
    const writeAction: AnyBotAction = {
      name: "create_task",
      riskLevel: "low",
      targetEntityType: "Task",
      execute: executeSpy,
    };

    const orchestrator = await buildOrchestrator(
      db,
      makeFixedToolCallLlm("create_task", { title: "伪造的写请求" }),
    );
    orchestrator.registry.register(writeAction);
    const adapter = makeFakeAdapter();

    const event = makeWechatMessageEvent({ senderImUserId: binding.wechatUserId, text: "帮我建个任务" });
    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(executeSpy).not.toHaveBeenCalled();
    expect(result.toolOutcomes?.[0]?.routedTo).toBe("rejected_unknown_tool");
    // PRD §7"反馈说人话，不暴露内部字段名"：拒绝文案不应包含内部工具名。
    expect(result.replyText).not.toContain("create_task");
  });

  it("[4] 只读闸正向：允许清单内的只读工具在微信通道正常执行", async () => {
    const db = new FakeBotDb();
    const member = makeMember();
    db.members.push(member);
    const binding = makeWechatBinding({ memberId: member.id });
    db.wechatBindings.push(binding);

    const executeSpy = jest.fn(async () => ({ tasks: [] }));
    const readAction: AnyBotAction = {
      name: "query_data",
      riskLevel: "low",
      targetEntityType: "Query",
      execute: executeSpy,
    };

    const orchestrator = await buildOrchestrator(
      db,
      makeFixedToolCallLlm("query_data", { queryType: "my_tasks" }),
    );
    orchestrator.registry.register(readAction);
    const adapter = makeFakeAdapter();

    const event = makeWechatMessageEvent({ senderImUserId: binding.wechatUserId });
    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(result.toolOutcomes?.[0]?.routedTo).toBe("dispatchToolCall");
  });

  // ---------------------------------------------------------------------
  // [5]-[7] 通道隔离硬门：A/B 两个不同微信成员互不可见
  // ---------------------------------------------------------------------

  it("[5] 两个不同微信成员各自建独立 session，session 数=2 且 memberId 不同", async () => {
    const db = new FakeBotDb();
    const memberA = makeMember({ name: "成员A" });
    const memberB = makeMember({ name: "成员B" });
    db.members.push(memberA, memberB);
    const bindingA = makeWechatBinding({ memberId: memberA.id });
    const bindingB = makeWechatBinding({ memberId: memberB.id });
    db.wechatBindings.push(bindingA, bindingB);

    const orchestrator = await buildOrchestrator(db);
    const adapter = makeFakeAdapter();

    const resultA = await orchestrator.handleMessageReceive(
      makeWechatMessageEvent({ senderImUserId: bindingA.wechatUserId, text: "A的第一条消息：我叫A" }),
      adapter,
    );
    const resultB = await orchestrator.handleMessageReceive(
      makeWechatMessageEvent({ senderImUserId: bindingB.wechatUserId, text: "B的第一条消息：我叫B" }),
      adapter,
    );

    expect(resultA.sessionId).toBeDefined();
    expect(resultB.sessionId).toBeDefined();
    expect(resultA.sessionId).not.toBe(resultB.sessionId);
    expect(db.sessions).toHaveLength(2);
  });

  it("[6] 隔离硬门：A 的会话历史（loadRecentHistory 消费的 ConversationMessage）不出现在 B 的会话里，反之亦然", async () => {
    const db = new FakeBotDb();
    const memberA = makeMember({ name: "成员A" });
    const memberB = makeMember({ name: "成员B" });
    db.members.push(memberA, memberB);
    const bindingA = makeWechatBinding({ memberId: memberA.id });
    const bindingB = makeWechatBinding({ memberId: memberB.id });
    db.wechatBindings.push(bindingA, bindingB);

    const orchestrator = await buildOrchestrator(db);
    const adapter = makeFakeAdapter();

    const resultA = await orchestrator.handleMessageReceive(
      makeWechatMessageEvent({
        senderImUserId: bindingA.wechatUserId,
        text: "机密信息：A的银行卡尾号1234",
      }),
      adapter,
    );
    const resultB = await orchestrator.handleMessageReceive(
      makeWechatMessageEvent({ senderImUserId: bindingB.wechatUserId, text: "查一下我的任务" }),
      adapter,
    );

    const messagesInSessionA = db.messages.filter((m) => m.sessionId === resultA.sessionId);
    const messagesInSessionB = db.messages.filter((m) => m.sessionId === resultB.sessionId);

    // A 的机密消息只应出现在 A 的会话里。
    expect(messagesInSessionA.some((m) => m.rawText?.includes("A的银行卡尾号1234"))).toBe(true);
    expect(messagesInSessionB.some((m) => m.rawText?.includes("A的银行卡尾号1234"))).toBe(false);
    // 两个会话物理上是不同的行（不同 sessionId），互不共享消息集合。
    expect(messagesInSessionA.every((m) => m.sessionId !== resultB.sessionId)).toBe(true);
  });

  it("[7] 隔离硬门：同一微信用户第二次发消息复用同一 session（同 memberId 内正常延续），不因裁剪逻辑误建新会话", async () => {
    const db = new FakeBotDb();
    const member = makeMember();
    db.members.push(member);
    const binding = makeWechatBinding({ memberId: member.id });
    db.wechatBindings.push(binding);

    const orchestrator = await buildOrchestrator(db);
    const adapter = makeFakeAdapter();

    const first = await orchestrator.handleMessageReceive(
      makeWechatMessageEvent({ senderImUserId: binding.wechatUserId, text: "第一条" }),
      adapter,
    );
    const second = await orchestrator.handleMessageReceive(
      makeWechatMessageEvent({ senderImUserId: binding.wechatUserId, text: "第二条" }),
      adapter,
    );

    expect(first.sessionId).toBe(second.sessionId);
    expect(db.sessions).toHaveLength(1);
  });

  // ---------------------------------------------------------------------
  // [8] 回归：飞书通道不受影响
  // ---------------------------------------------------------------------

  it("[8] 回归：飞书通道消息仍能看到全部已注册工具（不受微信允许清单限制）", async () => {
    const db = new FakeBotDb();
    const member = makeMember();
    db.members.push(member);
    db.imAccountBindings.push({
      id: randomUUID(),
      memberId: member.id,
      imChannel: "feishu",
      imUserId: "ou_feishu_test",
      isPrimary: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as ImAccountBinding);

    const capturedToolNames: string[] = [];
    const spyLlm: Pick<LlmService, "chat"> = {
      async chat(_messages, options) {
        capturedToolNames.push(...(options?.tools ?? []).map((t) => t.name));
        return { content: "好的", model: "stub", provider: "mock" };
      },
    };

    const orchestrator = await buildOrchestrator(db, spyLlm);
    orchestrator.registry.register({
      name: "create_task",
      riskLevel: "low",
      targetEntityType: "Task",
      execute: async () => ({}),
    });
    orchestrator.registry.register({
      name: "query_data",
      riskLevel: "low",
      targetEntityType: "Query",
      execute: async () => ({}),
    });
    const adapter = makeFakeAdapter();

    await orchestrator.handleMessageReceive(
      { ...makeWechatMessageEvent(), channel: "feishu", senderImUserId: "ou_feishu_test" },
      adapter,
    );

    expect(capturedToolNames).toContain("create_task");
    expect(capturedToolNames).toContain("query_data");
  });
});

// ---------------------------------------------------------------------
// [9]-[10] W2 返修 mutation 自证：委托子系统必须对微信只读通道恒不可达
// ---------------------------------------------------------------------

/**
 * 同 `bot.module.ts.onModuleInit()` 一致的真实接线：真实
 * `DelegationOrchestratorService` 挂到 `OrchestratorService
 * .setDelegationHooks()`，共用同一份 `FakeBotDb`（同 `delegation
 * -orchestration.spec.ts.buildHarness()` 手法，本文件额外补
 * `MemberWechatBinding` 仓储覆盖微信通道 `resolveMember()` 分支）——本文件
 * 其余用例的 `buildOrchestrator()` 从不调用 `setDelegationHooks()`，与生产
 * 环境（`bot.module.ts` 已接线）行为不同，本 helper 刻意补齐这个落差，
 * 否则测不出 `AUDIT-W2-SOL.md` §1 CONFIRMED 的真实绕过。
 */
async function buildOrchestratorWithDelegation(
  db: FakeBotDb,
): Promise<{
  orchestrator: OrchestratorService;
  delegationOrchestrator: DelegationOrchestratorService;
}> {
  const moduleRef = await Test.createTestingModule({
    providers: [
      OrchestratorService,
      LlmService,
      MockProvider,
      ReplayProvider,
      GlmProvider,
      DelegationService,
      DelegationOrchestratorService,
      DelegationNotifyOutcomeAction,
      { provide: getRepositoryToken(ConversationSession), useValue: makeFakeRepo(db.sessions) },
      { provide: getRepositoryToken(ConversationMessage), useValue: makeFakeRepo(db.messages) },
      { provide: getRepositoryToken(BotActionLog), useValue: makeFakeRepo(db.actionLogs) },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(ImAccountBinding), useValue: makeFakeRepo(db.imAccountBindings) },
      { provide: getRepositoryToken(MemberWechatBinding), useValue: makeFakeRepo(db.wechatBindings) },
      { provide: getRepositoryToken(Delegation), useValue: makeFakeRepo(db.delegations) },
    ],
  }).compile();

  const orchestrator = moduleRef.get(OrchestratorService);
  const delegationOrchestrator = moduleRef.get(DelegationOrchestratorService);
  const notifyAction = moduleRef.get(DelegationNotifyOutcomeAction);
  orchestrator.registry.register(notifyAction);

  // 同 bot.module.ts onModuleInit() 一致的真实接线——不重新实现一遍编排
  // 逻辑，直接复用生产环境同一套 setDelegationHooks() 调用方式。
  orchestrator.setDelegationHooks({
    tryRouteAsDelegationTarget: (event, member, adapter) =>
      delegationOrchestrator.tryRouteAsDelegationTarget(event, member, adapter),
    handleInitiatorMessage: (event, member, session, adapter) =>
      delegationOrchestrator.handleInitiatorMessage(event, member, session, adapter),
    handleDelegationCardAction: (event, registry, adapter) =>
      delegationOrchestrator.handleInitiatorConfirmCardAction(event, registry, adapter),
  });

  return { orchestrator, delegationOrchestrator };
}

describe("OrchestratorService（W2 返修：委托子系统对微信只读通道恒不可达）", () => {
  it("[9] 微信用户发委托触发词消息（姓名 0 命中，旧代码会直接写 Delegation 表的分支）→ delegationHooks 完全不被触发，Delegation 表不写入", async () => {
    const db = new FakeBotDb();
    const member = makeMember();
    db.members.push(member);
    const binding = makeWechatBinding({ memberId: member.id });
    db.wechatBindings.push(binding);

    const { orchestrator, delegationOrchestrator } = await buildOrchestratorWithDelegation(db);
    const tryRouteSpy = jest.spyOn(delegationOrchestrator, "tryRouteAsDelegationTarget");
    const handleInitiatorSpy = jest.spyOn(delegationOrchestrator, "handleInitiatorMessage");
    const adapter = makeFakeAdapter();

    const event = makeWechatMessageEvent({
      senderImUserId: binding.wechatUserId,
      text: "帮我去找不存在的人约一下开会时间",
    });
    const result = await orchestrator.handleMessageReceive(event, adapter);

    // 委托钩子完全不被调用——微信只读通道在 delegationHooks 调用点本身
    // 被短路，不是"调用了但内部因姓名 0 命中而拒绝"这种更弱的保证。
    expect(tryRouteSpy).not.toHaveBeenCalled();
    expect(handleInitiatorSpy).not.toHaveBeenCalled();
    // Delegation 表没有真实写入（旧代码这条分支 candidates.length!==1 会
    // 直接 delegationService.create()，见 AUDIT-W2-SOL.md §1 证据链步骤④）。
    expect(db.delegations).toHaveLength(0);
    // 消息仍被正常处理（走原有只读闸对话链路，不是被吞掉/无响应）。
    expect(result.handled).toBe(true);
    expect(result.reason).not.toBe("no_member_binding");
  });

  it("[10] 微信用户发委托触发词消息且命中真实活跃成员姓名（旧代码会因 event.channel=\"wechat_personal\" 传入只认 feishu/dingtalk/wecom 的 im_account_channel_enum 列查询而抛未捕获异常的分支）→ delegationHooks 不被触发、不抛异常、Delegation 表不写入", async () => {
    const db = new FakeBotDb();
    const initiator = makeMember({ name: "发起人" });
    const target = makeMember({ name: "张三" }); // 真实存在的活跃成员，姓名恰好 1 个匹配
    db.members.push(initiator, target);
    const binding = makeWechatBinding({ memberId: initiator.id });
    db.wechatBindings.push(binding);

    const { orchestrator, delegationOrchestrator } = await buildOrchestratorWithDelegation(db);
    const handleInitiatorSpy = jest.spyOn(delegationOrchestrator, "handleInitiatorMessage");
    const adapter = makeFakeAdapter();

    const event = makeWechatMessageEvent({
      senderImUserId: binding.wechatUserId,
      text: "帮我去找张三约一下开会时间",
    });

    // 直接 await（不包 try/catch）：若旧代码的枚举异常路径被真实触达，
    // 这里会抛出未捕获异常导致本测试失败——这就是"该路径不可达"的证据，
    // 不需要真实 Postgres 才能验证（FakeBotDb 不模拟枚举校验，机制性证据
    // 是 handleInitiatorSpy 从未被调用，下方 imBindingRepo 查询代码根本
    // 没有执行到，见 delegation-orchestrator.service.ts.handleInitiatorMessage()
    // 183-185 行那条查询）。
    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(handleInitiatorSpy).not.toHaveBeenCalled();
    expect(db.delegations).toHaveLength(0);
    expect(result.handled).toBe(true);
    expect(result.reason).not.toBe("no_member_binding");
  });
});

// ---------------------------------------------------------------------
// [11]-[13] W-DELIVERY 返修：微信通道回复送达（AUDIT-W2-RETURNFIX-SOL.md
// §5/§9 CONFIRMED）——真实 WechatAdapter.sendCard() 语义下（恒
// UNSUPPORTED_CHANNEL_CAPABILITY），orchestrator 必须把卡片降级为纯文本
// 经 sendMessage() 补投，用户不能收不到任何回复。本描述块全部用例改用
// `makeWechatRealisticAdapter()`，不用上方恒 success:true 的
// `makeFakeAdapter()`——那个假件正是让这个 bug 长期不可见的根因。
//
// mutation 自证操作记录（双向证据，详见 DELIVERY-W-DELIVERY.md）：
//   I. 把 orchestrator.service.ts `deliverCard()` 的降级分支整个删掉
//      （只保留 `await adapter.sendCard(target, card);`，不检测返回值）
//      → [11]/[12] 变红（sentMessages 长度回到 0，用户仍然收不到任何回复）
//   J. 保留降级分支但把 `cardToPlainText(card)` 换成硬编码空字符串/
//      "暂不支持" 之类的假文案 → [11]/[12] 变红（断言"文本包含真实处理
//      结果/真实引导文案"的部分失败）
// ---------------------------------------------------------------------
describe("OrchestratorService（W-DELIVERY 返修：微信通道回复送达）", () => {
  it("[11] 完整链路：查询类消息→GLM 命中 query_data→生成结果→sendCard 被拒(UNSUPPORTED_CHANNEL_CAPABILITY)后自动降级，微信用户经 sendMessage 收到含处理结果的文本", async () => {
    const db = new FakeBotDb();
    const member = makeMember();
    db.members.push(member);
    const binding = makeWechatBinding({ memberId: member.id });
    db.wechatBindings.push(binding);

    const readAction: AnyBotAction = {
      name: "query_data",
      riskLevel: "low",
      targetEntityType: "Query",
      execute: async () => ({ tasks: [] }),
    };
    const orchestrator = await buildOrchestrator(
      db,
      makeFixedToolCallLlm("query_data", { queryType: "my_tasks" }),
    );
    orchestrator.registry.register(readAction);
    const adapter = makeWechatRealisticAdapter();

    const event = makeWechatMessageEvent({ senderImUserId: binding.wechatUserId, text: "查一下我的任务" });
    const result = await orchestrator.handleMessageReceive(event, adapter);

    // 消息本身被正常处理、正常路由到 query_data（复用既有 [4] 已验证的
    // 只读闸正向路径），本用例的新增断言重点在"送达"这一步。
    expect(result.handled).toBe(true);
    expect(result.toolOutcomes?.[0]?.routedTo).toBe("dispatchToolCall");

    // sendCard 确实被调用过、也确实按真实微信语义被拒绝——不是"根本没走
    // 卡片这条路径就侥幸测过了"。
    expect(adapter.sendCardCalls).toHaveLength(1);

    // 核心断言：orchestrator 检测到 UNSUPPORTED_CHANNEL_CAPABILITY 后，
    // 真的调用了 sendMessage() 补投，且文本内容来自被拒绝的那张卡片本身
    // （标题"处理结果" + query_data 字段"已处理"），不是一句硬编码的
    // "暂不支持"/空字符串。
    expect(adapter.sentMessages).toHaveLength(1);
    const deliveredText = adapter.sentMessages[0]?.text ?? "";
    expect(deliveredText).not.toBe("");
    expect(deliveredText).toContain("处理结果");
    expect(deliveredText).toContain("query_data");
    expect(deliveredText).toContain("已处理");
    expect(deliveredText).not.toContain("暂不支持");
  });

  it("[12] 未绑定微信陌生用户同样能收到引导文案（sendUnboundGuidanceCardOnce 同一降级路径）", async () => {
    const db = new FakeBotDb();
    const orchestrator = await buildOrchestrator(db);
    const adapter = makeWechatRealisticAdapter();

    const event = makeWechatMessageEvent({ senderImUserId: "wx_stranger@im.wechat" });
    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.reason).toBe("no_member_binding");
    expect(result.guidanceCardSent).toBe(true);
    expect(adapter.sendCardCalls).toHaveLength(1);
    expect(adapter.sentMessages).toHaveLength(1);
    const deliveredText = adapter.sentMessages[0]?.text ?? "";
    expect(deliveredText).toContain("还没绑定 ERP 账号");
    expect(deliveredText).toContain("登录 ERP → 个人设置 → 绑定飞书账号");
  });

  it("[13] 飞书零影响回归：飞书通道 sendCard 正常 success:true，deliverCard() 不触发 sendMessage 兜底（与返修前行为完全一致）", async () => {
    const db = new FakeBotDb();
    const member = makeMember();
    db.members.push(member);
    db.imAccountBindings.push({
      id: randomUUID(),
      memberId: member.id,
      imChannel: "feishu",
      imUserId: "ou_feishu_delivery_test",
      isPrimary: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as ImAccountBinding);

    const orchestrator = await buildOrchestrator(db);
    // 复用上方恒 success:true 的假件——这正是真实 FeishuAdapter.sendCard()
    // 在配置齐全时的正常返回契约（见 feishu.adapter.ts sendRaw()，
    // response.code===0 时 success:true）。
    const adapter = makeFakeAdapter();

    const event = { ...makeWechatMessageEvent(), channel: "feishu" as const, senderImUserId: "ou_feishu_delivery_test", text: "你好" };
    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.handled).toBe(true);
    expect(adapter.sentCards).toHaveLength(1);
    // 核心回归断言：sendCard 成功时绝不触发 sendMessage 兜底，飞书通道
    // 行为与本卡返修前完全一致。
    expect(adapter.sentMessages).toHaveLength(0);
  });
});
