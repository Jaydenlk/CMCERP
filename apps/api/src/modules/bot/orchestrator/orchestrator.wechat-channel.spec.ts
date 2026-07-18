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
//
// mutation 自证操作记录（双向证据，详见 `DELIVERY-W2.md`）：
//   E. 掏空 `resolveMember()` 微信分支的 `status: "ACTIVE"` 过滤条件
//      （改成不带 status 条件查询）→ [2] 变红（REVOKED 绑定也能解析出身份）
//   F. 掏空 `getOrCreateSession()` 的 `memberId` 限定（如误用同一个
//      chatId/imChannel 复用条件而非 memberId）→ [5]-[7] 隔离测试变红
//      （B 会在 A 的会话里看到自己的消息，或反之）
//   G. 掏空 `routeToolCalls()` 里 `isToolCallAllowed()` 那道判断
//      （删掉该 if 块）→ [3] 变红（write action 的 execute() 被真实调用）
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
} {
  const sentCards: { target: unknown; card: Record<string, unknown> }[] = [];
  return {
    sentCards,
    async sendMessage() {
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
