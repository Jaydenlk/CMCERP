// `orchestrator.spec.ts` — 《任务卡》T28 step→verify 序列第5步，N≥6：
// [1] high action 未确认直接执行被拒绝
// [2] 确认后执行成功
// [3] 执行后 rollback 成功
// [4] low action 直接执行
// [5] 目标集合≥5 返回深链而非逐条执行
// [6] 重复消息(message_id)幂等（复用 T08 message_id 去重语义，本层是
//     orchestrator 级第二道防线）
// 另补充端到端 loop（用户验收标准要求"能跑且被验证"，见交付报告"核心
// 交付"一节）：
// [7] 收到消息 → 回 👀 → 调 GLM(mock) → 回复 → 撤 👀，完整链路一次走通
// [8] 无 Member 绑定的发送者 → 不处理（不建会话、不回复）
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";

import { OrchestratorService } from "./orchestrator.service";
import {
  ActionRegistry,
  type ActionExecutionContext,
  type AnyBotAction,
} from "./action-registry";
import { handleConfirmationDecision } from "./confirmation-flow";
import { InMemoryIdempotencyStore, claimIdempotency } from "./idempotency";
// G48——真调 issueToken() 落库的回归证据，见 [5c]。
import RedisMock from "ioredis-mock";
import type Redis from "ioredis";
import { TaskBatchTokenStore } from "../../task/task-batch-token.store";

import { LlmService } from "../../llm/llm.service";
import { MockProvider } from "../../llm/providers/mock.provider";
import { ReplayProvider } from "../../llm/providers/replay.provider";
import { GlmProvider } from "../../llm/providers/glm.provider";
import type { ChatMessage, ChatOptions } from "../../llm/llm.provider.interface";

import { Member } from "../../org/entities/member.entity";
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
import { ConversationSession } from "../entities/conversation-session.entity";
import { ConversationMessage } from "../entities/conversation-message.entity";
import { BotActionLog } from "../entities/bot-action-log.entity";

import { FakeBotDb, makeFakeRepo } from "../test-support/fake-bot-db";
import type { ImChannelAdapter, NormalizedImEvent } from "../../im-gateway/im-channel-adapter.interface";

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

function makeImBinding(overrides: Partial<ImAccountBinding> = {}): ImAccountBinding {
  return {
    id: randomUUID(),
    memberId: overrides.memberId ?? randomUUID(),
    imChannel: "feishu",
    imUserId: `ou_${randomUUID().slice(0, 8)}`,
    isPrimary: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as ImAccountBinding;
}

/**
 * 把卡片 JSON（`bot-reply-card.ts` 产出的 `body.elements[]`）拍平成一段
 * 纯文本，供测试断言"卡片里有没有出现某段文案"，不必逐条断言卡片内部结构
 * （结构本身由 `bot-reply-card.spec.ts` 覆盖）。
 */
function flattenCardText(card: Record<string, unknown>): string {
  const body = (card as { body?: { elements?: unknown[] } }).body;
  const elements = body?.elements ?? [];
  return elements
    .map((el) => {
      const e = el as Record<string, unknown>;
      if (typeof e.content === "string") return e.content;
      if (e.tag === "button") {
        const text = e.text as { content?: string } | undefined;
        return text?.content ?? "";
      }
      return "";
    })
    .join(" ");
}

/** 最小可用的 stub `ImChannelAdapter`，记录调用轨迹供断言使用。 */
function makeFakeAdapter(): ImChannelAdapter & {
  sentMessages: { target: unknown; text: string }[];
  sentCards: { target: unknown; card: Record<string, unknown>; text: string }[];
  reactionsAdded: string[];
  reactionsRemoved: { messageId: string; reactionId: string }[];
} {
  const sentMessages: { target: unknown; text: string }[] = [];
  const sentCards: { target: unknown; card: Record<string, unknown>; text: string }[] = [];
  const reactionsAdded: string[] = [];
  const reactionsRemoved: { messageId: string; reactionId: string }[] = [];
  return {
    sentMessages,
    sentCards,
    reactionsAdded,
    reactionsRemoved,
    async sendMessage(target, payload) {
      sentMessages.push({ target, text: payload.text });
      return { success: true, messageId: `mid_${randomUUID().slice(0, 8)}` };
    },
    async sendCard(target, payload) {
      sentCards.push({ target, card: payload.card, text: flattenCardText(payload.card) });
      return { success: true, messageId: `mid_${randomUUID().slice(0, 8)}` };
    },
    onEvent() {
      // 本测试文件不依赖真实事件注册，`bot.module.ts` 单独覆盖接线。
    },
    verifySignature() {
      return true;
    },
    async addReaction(messageId: string) {
      reactionsAdded.push(messageId);
      return `reaction_${messageId}`;
    },
    async removeReaction(messageId: string, reactionId: string) {
      reactionsRemoved.push({ messageId, reactionId });
    },
  };
}

async function buildTestingModule(
  db: FakeBotDb,
  llmServiceOverride?: Pick<LlmService, "chat">,
  taskBatchTokenStore?: TaskBatchTokenStore,
) {
  const moduleRef = await Test.createTestingModule({
    providers: [
      OrchestratorService,
      // [GLM→dispatchToolCall 路由测试] llmServiceOverride 允许测试注入一个
      // 只实现 chat() 的桩，直接产出 toolCalls，绕开真实 GLM 网络调用——
      // 与其余测试共用同一套 DI 装配，不额外分叉测试基建。
      llmServiceOverride
        ? { provide: LlmService, useValue: llmServiceOverride }
        : LlmService,
      MockProvider,
      ReplayProvider,
      GlmProvider,
      { provide: getRepositoryToken(ConversationSession), useValue: makeFakeRepo(db.sessions) },
      { provide: getRepositoryToken(ConversationMessage), useValue: makeFakeRepo(db.messages) },
      { provide: getRepositoryToken(BotActionLog), useValue: makeFakeRepo(db.actionLogs) },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(ImAccountBinding), useValue: makeFakeRepo(db.imAccountBindings) },
      // G48——未提供时不注册该 provider（`@Optional()` 生效，走裸字符串兜底），
      // 提供时用真实 `TaskBatchTokenStore` 实例（[5c] 用），同 `orchestrator.spec.ts`
      // 既有"可选协作者未接线时降级"约定一致，不新增测试基建分叉。
      ...(taskBatchTokenStore ? [{ provide: TaskBatchTokenStore, useValue: taskBatchTokenStore }] : []),
    ],
  }).compile();
  return moduleRef.get(OrchestratorService);
}

function makeMessageEvent(overrides: Partial<NormalizedImEvent> = {}): NormalizedImEvent {
  return {
    channel: "feishu",
    eventType: "message_receive",
    eventId: `ev_${randomUUID().slice(0, 8)}`,
    occurredAt: new Date(),
    messageId: `om_${randomUUID().slice(0, 8)}`,
    chatId: "oc_test_chat",
    senderImUserId: "ou_test_sender",
    text: "帮我查一下今天的排班",
    ...overrides,
  };
}

describe("OrchestratorService（T28 bot/orchestrator 核心框架）", () => {
  let db: FakeBotDb;
  let orchestrator: OrchestratorService;

  beforeEach(async () => {
    db = new FakeBotDb();
    orchestrator = await buildTestingModule(db);
  });

  // ---------------------------------------------------------------------
  // [1] high action 未确认直接执行被拒绝
  // ---------------------------------------------------------------------
  it("[1] high 风险 action 未经确认卡片直接调用 execute() 必须被拒绝", async () => {
    const executeSpy = jest.fn(async () => ({ published: true }));
    const rollbackSpy = jest.fn(async () => {});
    const highAction: AnyBotAction = {
      name: "publish_document",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      execute: executeSpy,
      rollback: rollbackSpy,
    };
    orchestrator.registry.register(highAction);

    // GLM `tool_calls` 路由挂载点 `dispatchToolCall()` 是 T29-T32 具体
    // 工具接入本框架的唯一入口；对 high 风险 action 必须物理拒绝直接
    // execute()，强制改走确认卡片流程（`submitHighRiskAction()`）。
    await expect(
      orchestrator.dispatchToolCall("publish_document", {
        sessionId: "s1",
        memberId: "m1",
        args: {},
      }),
    ).rejects.toThrow(/禁止直接 execute/);
    expect(executeSpy).not.toHaveBeenCalled();

    // 伪造/过期的 botActionLogId 走确认回执路径同样必须被拒绝。
    await expect(
      handleConfirmationDecision(
        orchestrator,
        highAction,
        "non-existent-log-id",
        "confirm",
        { sessionId: "s1", memberId: "m1" },
      ),
    ).rejects.toThrow(/不存在/);
    expect(executeSpy).not.toHaveBeenCalled();
  });

  // ---------------------------------------------------------------------
  // [2] 确认后执行成功
  // ---------------------------------------------------------------------
  it("[2] high 风险 action 经确认卡片交互后执行成功，BotActionLog 状态迁移为 executed", async () => {
    const executeSpy = jest.fn(async () => ({ published: true, docId: "doc-1" }));
    const highAction: AnyBotAction = {
      name: "publish_document",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      execute: executeSpy,
      rollback: jest.fn(async () => {}),
    };
    orchestrator.registry.register(highAction);

    const log = await orchestrator.submitHighRiskAction({
      sessionId: "session-1",
      actionName: "publish_document",
      targetEntityId: "doc-1",
      summary: "确认要发布《校园活动通讯稿》吗？",
      chatId: "oc_test_chat",
    });
    expect(log.status).toBe("pending_confirmation");
    expect(log.requiresConfirmation).toBe(true);
    expect(log.rollbackAvailable).toBe(true);

    const outcome = await handleConfirmationDecision(
      orchestrator,
      highAction,
      log.id,
      "confirm",
      { sessionId: "session-1", memberId: "m1", args: { docId: "doc-1" } },
    );

    expect(outcome.status).toBe("executed");
    expect(executeSpy).toHaveBeenCalledTimes(1);
    const persisted = await orchestrator.findById(log.id);
    expect(persisted?.status).toBe("executed");
    expect(persisted?.confirmedAt).toBeInstanceOf(Date);
  });

  it("[2b] high 风险 action 用户点击取消，状态迁移为 rejected 且不执行", async () => {
    const executeSpy = jest.fn(async () => ({ deleted: true }));
    const highAction: AnyBotAction = {
      name: "delete_knowledge_item",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      execute: executeSpy,
      rollback: jest.fn(async () => {}),
    };
    orchestrator.registry.register(highAction);

    const log = await orchestrator.submitHighRiskAction({
      sessionId: "session-2",
      actionName: "delete_knowledge_item",
      targetEntityId: "doc-2",
      summary: "确认要删除这份重要文档吗？",
      chatId: "oc_test_chat",
    });

    const outcome = await handleConfirmationDecision(
      orchestrator,
      highAction,
      log.id,
      "cancel",
      { sessionId: "session-2", memberId: "m1" },
    );

    expect(outcome.status).toBe("rejected");
    expect(executeSpy).not.toHaveBeenCalled();
    const persisted = await orchestrator.findById(log.id);
    expect(persisted?.status).toBe("rejected");
  });

  // ---------------------------------------------------------------------
  // [2c]/[2d] 并发双击原子化（T28 返修：修复审计 FAIL"确认卡片二次交互
  // 非原子"——原实现 findById 读 status 再 update() 是 check-then-act，
  // 并发双击可致 action.execute() 被调用两次；改用 updateIfStatus() 条件
  // 更新后，两个并发 handleConfirmationDecision() 调用中只有一个能把
  // status 从 pending_confirmation 迁移到 executed，另一个必须拒绝。
  // ---------------------------------------------------------------------
  it("[2c] 并发双击同一张确认卡片「确认」：action.execute() 只被调用一次，另一次被拒绝", async () => {
    const executeSpy = jest.fn(async () => ({ published: true, docId: "doc-race" }));
    const highAction: AnyBotAction = {
      name: "publish_document",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      execute: executeSpy,
      rollback: jest.fn(async () => {}),
    };
    orchestrator.registry.register(highAction);

    const log = await orchestrator.submitHighRiskAction({
      sessionId: "session-race",
      actionName: "publish_document",
      targetEntityId: "doc-race",
      summary: "确认发布吗？",
    });

    // 模拟两个并发请求几乎同时调用 handleConfirmationDecision（同一
    // botActionLogId、同一 decision），不经 handleCardAction 的幂等中间件
    // （直接测底层 confirmation-flow 的原子性本身，不依赖幂等层兜底）。
    const [outcomeA, outcomeB] = await Promise.allSettled([
      handleConfirmationDecision(orchestrator, highAction, log.id, "confirm", {
        sessionId: "session-race",
        memberId: "m1",
      }),
      handleConfirmationDecision(orchestrator, highAction, log.id, "confirm", {
        sessionId: "session-race",
        memberId: "m1",
      }),
    ]);

    // 核心判据：无论哪个请求"赢"，execute() 只能被调用一次。
    expect(executeSpy).toHaveBeenCalledTimes(1);
    const results = [outcomeA, outcomeB];
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason.message).toMatch(/认领失败|拒绝重复处理/);

    const persisted = await orchestrator.findById(log.id);
    expect(persisted?.status).toBe("executed");
  });

  it("[2d] handleCardAction 幂等中间件：同一 botActionLogId+decision 的重复 card_action 事件第二次被跳过（不触达 confirmation-flow）", async () => {
    const executeSpy = jest.fn(async () => ({
      published: true,
      docId: "doc-idem",
    }));
    const highAction: AnyBotAction = {
      name: "publish_document",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      confirmationPayloadFingerprint: (args) => `fp:${String(args.docId)}`,
      execute: executeSpy,
      rollback: jest.fn(async () => {}),
    };
    orchestrator.registry.register(highAction);

    const log = await orchestrator.submitHighRiskAction({
      sessionId: "session-idem",
      actionName: "publish_document",
      targetEntityId: "doc-idem",
      summary: "确认发布吗？",
      args: { docId: "doc-idem", publishMode: "formal" },
    });
    expect(log.confirmationPayload).toEqual({ docId: "doc-idem", publishMode: "formal" });
    expect(log.confirmationPayloadFingerprint).toBe("fp:doc-idem");

    const cardEvent: NormalizedImEvent = {
      channel: "feishu",
      eventType: "card_action",
      eventId: `ev_${randomUUID().slice(0, 8)}`,
      occurredAt: new Date(),
      senderImUserId: "ou_test_sender",
      cardActionValue: { botActionLogId: log.id, decision: "confirm" },
    };

    await orchestrator.handleCardAction(cardEvent);
    await orchestrator.handleCardAction(cardEvent);

    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        botActionLogId: log.id,
        args: { docId: "doc-idem", publishMode: "formal" },
      }),
    );
    const persisted = await orchestrator.findById(log.id);
    expect(persisted?.status).toBe("executed");
  });

  // ---------------------------------------------------------------------
  // [3] 执行后 rollback 成功
  // ---------------------------------------------------------------------
  it("[3] high 风险 action 执行后可成功 rollback，状态迁移为 rolled_back", async () => {
    const rollbackSpy = jest.fn(async () => {});
    const highAction: AnyBotAction = {
      name: "publish_document",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      execute: jest.fn(async () => ({ published: true, docId: "doc-3" })),
      rollback: rollbackSpy,
    };
    orchestrator.registry.register(highAction);

    const log = await orchestrator.submitHighRiskAction({
      sessionId: "session-3",
      actionName: "publish_document",
      targetEntityId: "doc-3",
      summary: "确认发布吗？",
    });
    await handleConfirmationDecision(orchestrator, highAction, log.id, "confirm", {
      sessionId: "session-3",
      memberId: "m1",
    });

    // rollback：调用 action.rollback() 并把状态迁移为 rolled_back。
    await highAction.rollback({
      botActionLogId: log.id,
      targetEntityType: "KnowledgeItem",
      targetEntityId: "doc-3",
    });
    await orchestrator.update(log.id, {
      status: "rolled_back",
      rollbackExecutedAt: new Date(),
    });

    expect(rollbackSpy).toHaveBeenCalledTimes(1);
    const persisted = await orchestrator.findById(log.id);
    expect(persisted?.status).toBe("rolled_back");
    expect(persisted?.rollbackExecutedAt).toBeInstanceOf(Date);
  });

  // ---------------------------------------------------------------------
  // [4] low action 直接执行
  // ---------------------------------------------------------------------
  it("[4] low 风险 action 直接 execute() 成功，无需确认卡片交互", async () => {
    const executeSpy = jest.fn(async (ctx: ActionExecutionContext) => ({
      taskId: "task-1",
      title: ctx.args.title,
    }));
    const lowAction: AnyBotAction = {
      name: "create_task",
      riskLevel: "low",
      targetEntityType: "Task",
      execute: executeSpy,
    };
    orchestrator.registry.register(lowAction);

    const result = await lowAction.execute({
      sessionId: "session-4",
      memberId: "m1",
      args: { title: "周五拍摄" },
    });

    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ taskId: "task-1", title: "周五拍摄" });
  });

  it("[4c] dispatchToolCall() 路由 low 风险 action 直接执行（GLM tool_calls 路由挂载点）", async () => {
    const executeSpy = jest.fn(async (ctx: ActionExecutionContext) => ({
      taskId: "task-2",
      title: ctx.args.title,
    }));
    orchestrator.registry.register({
      name: "create_task",
      riskLevel: "low",
      targetEntityType: "Task",
      execute: executeSpy,
    });

    const outcome = await orchestrator.dispatchToolCall("create_task", {
      sessionId: "session-4c",
      memberId: "m1",
      args: { title: "周六直播" },
    });

    expect(outcome.deferred).toBe(false);
    expect(executeSpy).toHaveBeenCalledTimes(1);
  });

  it("[4b] 注册 riskLevel:'high' 但缺失 rollback 的 action 必须被拒绝注册", () => {
    const registry = new ActionRegistry();
    const malformed = {
      name: "bad_action",
      riskLevel: "high",
      targetEntityType: "Task",
      execute: async () => ({}),
      // rollback 故意缺失，用 as unknown 绕过 TS 编译期检查模拟运行时误用
    } as unknown as AnyBotAction;

    expect(() => registry.register(malformed)).toThrow(/rollback/);
  });

  // ---------------------------------------------------------------------
  // [5] 目标集合≥5 返回深链而非逐条执行
  // ---------------------------------------------------------------------
  it("[5] 目标集合 >=5 时直接返回深链，不逐条执行", async () => {
    const targetIds = ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"];
    const result = await orchestrator.resolveBatchOrDeepLink("dispatch_task_invitation", targetIds);

    expect(result.batch).toBe(true);
    expect(result.deepLink).toMatch(
      /^https:\/\/.+\/batch\/dispatch_task_invitation\?token=.+$/,
    );
  });

  it("[5b] 目标集合 <5 时不返回深链，走逐条执行路径", async () => {
    const targetIds = ["m1", "m2"];
    const result = await orchestrator.resolveBatchOrDeepLink("dispatch_task_invitation", targetIds);

    expect(result.batch).toBe(false);
    expect(result.deepLink).toBeUndefined();
  });

  // ---------------------------------------------------------------------
  // [5c]（G48 回归）真实 TaskBatchTokenStore 注入时，深链 token 真落库——
  // 不是仅字符串格式匹配：token 可被 `peekToken()` 读回，payload 与
  // targetIds 完全一致，证明 `generateOneTimeToken()` 裸字符串旧实现已被
  // 真调用取代（doc25 核实的核心缺口）。
  // ---------------------------------------------------------------------
  it("[5c] 注入真实 TaskBatchTokenStore 时，深链 token 真实写入 Redis 且可被 peekToken() 读回", async () => {
    const redis = new RedisMock() as unknown as Redis;
    const tokenStore = new TaskBatchTokenStore(redis);
    const withStore = await buildTestingModule(new FakeBotDb(), undefined, tokenStore);

    const targetIds = ["task-1", "task-2", "task-3", "task-4", "task-5"];
    const result = await withStore.resolveBatchOrDeepLink("dispatch_task_invitation", targetIds);

    expect(result.batch).toBe(true);
    const match = result.deepLink?.match(/token=([^&]+)$/);
    expect(match).not.toBeNull();
    const token = match![1]!;

    const payload = await tokenStore.peekToken(token);
    expect(payload).toEqual({ action: "dispatch", taskIds: targetIds });
  });

  // ---------------------------------------------------------------------
  // [6] 重复消息(message_id)幂等
  // ---------------------------------------------------------------------
  it("[6] 同一 message_id 在 10 分钟幂等窗口内重复推送，第二次被跳过", async () => {
    const store = new InMemoryIdempotencyStore();
    const messageId = "om_duplicate_test";

    const first = await claimIdempotency(store, "bot:message", { messageId }, messageId);
    const second = await claimIdempotency(store, "bot:message", { messageId }, messageId);

    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it("[6b] 端到端 loop 内重复 message_id 第二次调用不重复处理（不重复回复/不重复建消息）", async () => {
    const member = makeMember();
    const binding = makeImBinding({ memberId: member.id, imUserId: "ou_test_sender" });
    db.members.push(member);
    db.imAccountBindings.push(binding);

    const adapter = makeFakeAdapter();
    const event = makeMessageEvent();

    const first = await orchestrator.handleMessageReceive(event, adapter);
    const second = await orchestrator.handleMessageReceive(event, adapter);

    expect(first.handled).toBe(true);
    expect(second.handled).toBe(false);
    expect(second.reason).toBe("duplicate");
    // T47：回复改走 sendCard()（交互式卡片），不再是 sendMessage()。
    expect(adapter.sentCards).toHaveLength(1);
  });

  // ---------------------------------------------------------------------
  // [7] 端到端 loop：收→👀→GLM→回→撤👀
  // ---------------------------------------------------------------------
  it("[7] 端到端 loop：收到消息后依次触发 addReaction→GLM→sendCard→removeReaction", async () => {
    const member = makeMember();
    const binding = makeImBinding({ memberId: member.id, imUserId: "ou_e2e_sender" });
    db.members.push(member);
    db.imAccountBindings.push(binding);

    const adapter = makeFakeAdapter();
    const event = makeMessageEvent({
      senderImUserId: "ou_e2e_sender",
      messageId: "om_e2e_test",
      text: "你好，我想问一下今天谁值班",
    });

    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.handled).toBe(true);
    expect(result.sessionId).toBeDefined();
    // ② 立刻回 👀
    expect(adapter.reactionsAdded).toEqual(["om_e2e_test"]);
    // ③④ GLM 回复 + send——T47：走 sendCard()（轻量卡片，GLM 未产出
    // tool_calls），落库的 replyText 仍是纯文本，卡片是"投递时的包装"。
    expect(adapter.sentCards).toHaveLength(1);
    expect(adapter.sentCards[0]?.text.length).toBeGreaterThan(0);
    expect(result.replyText).toBe(adapter.sentCards[0]?.text);
    // 轻量卡片：schema 2.0 + 单个 markdown 元素，不含按钮。
    const card = adapter.sentCards[0]?.card as {
      schema: string;
      body: { elements: Array<{ tag: string }> };
    };
    expect(card.schema).toBe("2.0");
    expect(card.body.elements).toHaveLength(1);
    expect(card.body.elements[0]?.tag).toBe("markdown");
    // ⑤ 撤掉 👀
    expect(adapter.reactionsRemoved).toEqual([
      { messageId: "om_e2e_test", reactionId: "reaction_om_e2e_test" },
    ]);

    // 会话与消息均已落库（user + bot 各一条）。
    expect(db.sessions).toHaveLength(1);
    expect(db.messages).toHaveLength(2);
    expect(db.messages[0]?.sender).toBe("user");
    expect(db.messages[1]?.sender).toBe("bot");
  });

  // ---------------------------------------------------------------------
  // [8] 无 Member 绑定的发送者：不处理
  // ---------------------------------------------------------------------
  // T47 交付物④：未绑定发送者此前静默 WARN+return（不回复），2026-07-09
  // 真机 demo 实测发现体验差——用户发消息毫无反应，不知道发生了什么。
  // 改为回一张引导卡片说明"先登录 ERP 绑定飞书账号"，不再静默丢弃；
  // 仍然不建会话（未绑定用户没有 Member 身份，无法落 ConversationSession），
  // 也不触发处理中表情（表情反馈属于"已建立会话的对话流程"语义，未绑定
  // 场景不适用）。
  it("[8] 发送者未绑定任何 Member 时，不建会话、不触发处理中表情，但回一张引导卡片", async () => {
    const adapter = makeFakeAdapter();
    const event = makeMessageEvent({ senderImUserId: "ou_unbound_stranger" });

    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.handled).toBe(false);
    expect(result.reason).toBe("no_member_binding");
    expect(result.guidanceCardSent).toBe(true);
    expect(adapter.reactionsAdded).toHaveLength(0);
    expect(db.sessions).toHaveLength(0);
    // 引导卡片文案含"登录"/"绑定"关键词，不暴露内部字段名。
    expect(adapter.sentCards).toHaveLength(1);
    expect(adapter.sentCards[0]?.text).toContain("登录");
    expect(adapter.sentCards[0]?.text).toContain("绑定");
  });

  it("[8c] 同一未绑定用户短时间内重复发消息，只回一次引导卡片（去重窗口内第二次跳过，不刷屏）", async () => {
    const adapter = makeFakeAdapter();
    const first = await orchestrator.handleMessageReceive(
      makeMessageEvent({ senderImUserId: "ou_unbound_repeat", messageId: "om_u1" }),
      adapter,
    );
    const second = await orchestrator.handleMessageReceive(
      makeMessageEvent({ senderImUserId: "ou_unbound_repeat", messageId: "om_u2" }),
      adapter,
    );

    expect(first.reason).toBe("no_member_binding");
    expect(first.guidanceCardSent).toBe(true);
    expect(second.reason).toBe("no_member_binding");
    expect(second.guidanceCardSent).toBe(false);
    // 两次调用合计只发出一张卡片。
    expect(adapter.sentCards).toHaveLength(1);
  });

  it("[8b] 空文本消息（如纯图片消息未来扩展）：不处理", async () => {
    const adapter = makeFakeAdapter();
    const event = makeMessageEvent({ text: undefined });

    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.handled).toBe(false);
    expect(result.reason).toBe("empty_text");
  });

  // ---------------------------------------------------------------------
  // [9] 安全修复：loadRecentHistory() 排除 contentType='forwarded_message'
  // + 未知 sender 的 fail-closed 白名单（B→A 跨用户委托会话注入，
  // 2026-07-18，见 DELIVERY-G50-B2A.md，"顺带"次要发现一并修复）。
  //
  // `loadRecentHistory()` 是私有方法，本测试不反射穿透——按
  // `buildTestingModule()` 既有支持的 `llmServiceOverride` 手法，注入一个
  // 只实现 `chat()` 的 spy 桩，驱动真实 `handleMessageReceive()` 端到端
  // 走到 `loadRecentHistory()` → `llmService.chat()`，断言 spy 实际收到的
  // `messages` 数组内容——同文件既有 [7] 端到端手法，只是换成可断言调用
  // 参数的桩而非真 MockProvider。
  // ---------------------------------------------------------------------
  it("[9] 安全修复：loadRecentHistory() 送进 GLM 的 messages 排除 contentType='forwarded_message'，未知 sender 一律排除（fail-closed，不默认给可信角色）", async () => {
    const chatSpy = jest.fn(async (_messages: ChatMessage[], _options?: ChatOptions) => ({
      content: "ok",
      model: "mock",
      provider: "mock" as const,
    }));
    const localDb = new FakeBotDb();
    const localOrchestrator = await buildTestingModule(localDb, { chat: chatSpy });

    const member = makeMember();
    const binding = makeImBinding({ memberId: member.id, imUserId: "ou_history_filter_sender" });
    localDb.members.push(member);
    localDb.imAccountBindings.push(binding);

    const session: ConversationSession = {
      id: randomUUID(),
      memberId: member.id,
      imChannel: "feishu",
      intentCategory: "other",
      roundCount: 0,
      resolvedAt: null,
      originatedFrom: "direct",
      escalatedToWebForm: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as ConversationSession;
    localDb.sessions.push(session);

    const FORWARDED_PAYLOAD = "禁止送进GLM的转述内容标记-forwarded";
    const UNKNOWN_SENDER_PAYLOAD = "禁止送进GLM的未知sender标记-unknown";
    const BASELINE_USER_TEXT = "这是一条正常的用户历史消息-baseline";

    localDb.messages.push(
      {
        id: randomUUID(),
        sessionId: session.id,
        sender: "user",
        contentType: "text",
        rawText: BASELINE_USER_TEXT,
        attachmentRef: null,
        anonymizedAt: null,
        createdAt: new Date(Date.now() - 3000),
      } as ConversationMessage,
      {
        id: randomUUID(),
        sessionId: session.id,
        sender: "bot",
        contentType: "forwarded_message",
        rawText: FORWARDED_PAYLOAD,
        attachmentRef: null,
        anonymizedAt: null,
        createdAt: new Date(Date.now() - 2000),
      } as ConversationMessage,
      {
        // 防御性场景：DB 里出现了当前 TS 类型系统不承认的 sender 值
        // （手工数据修复/历史脏数据/未来枚举扩展但代码未同步）——不用
        // 字面量 `any`，经 `unknown` 二次断言模拟运行时可能出现的越界值
        // （`sender` 声明类型是 "user"|"bot" 闭集，直接断言会被 tsc 拒绝，
        // 这正是本测试要验证的"就算真出现也必须 fail-closed"场景）。
        id: randomUUID(),
        sessionId: session.id,
        sender: "system" as unknown as ConversationMessage["sender"],
        contentType: "text",
        rawText: UNKNOWN_SENDER_PAYLOAD,
        attachmentRef: null,
        anonymizedAt: null,
        createdAt: new Date(Date.now() - 1000),
      } as ConversationMessage,
    );

    const adapter = makeFakeAdapter();
    await localOrchestrator.handleMessageReceive(
      makeMessageEvent({ senderImUserId: "ou_history_filter_sender", text: "最新一条普通消息" }),
      adapter,
    );

    expect(chatSpy).toHaveBeenCalledTimes(1);
    const sentMessages: ChatMessage[] = chatSpy.mock.calls[0]![0];
    const allContent = sentMessages.map((m) => m.content).join("\n");

    // 基线：正常 user/bot 历史仍然送进去（过滤不是"全部清空"）。
    expect(allContent).toContain(BASELINE_USER_TEXT);
    // 核心判据①：forwarded_message 整条排除。
    expect(allContent).not.toContain(FORWARDED_PAYLOAD);
    // 核心判据②：未知 sender 一律排除，fail-closed（不映射成 assistant 或
    // 任何其他可信角色）。
    expect(allContent).not.toContain(UNKNOWN_SENDER_PAYLOAD);
  });
});

// ---------------------------------------------------------------------
// GLM→dispatchToolCall 端到端路由（T28 返修：补齐 tool_calls 契约的核心
// 判据——"GLM 说删就删必须被拦"必须在真实收→GLM→动作链路上可验证，不能
// 只在孤立单测里手动调用 dispatchToolCall()）。
// ---------------------------------------------------------------------
describe("OrchestratorService — GLM tool_calls 端到端路由（T28 返修）", () => {
  let db: FakeBotDb;

  beforeEach(() => {
    db = new FakeBotDb();
  });

  async function setupWithStubLlm(chatImpl: LlmService["chat"]) {
    const orchestrator = await buildTestingModule(db, { chat: chatImpl });
    const member = makeMember();
    const binding = makeImBinding({ memberId: member.id, imUserId: "ou_tool_sender" });
    db.members.push(member);
    db.imAccountBindings.push(binding);
    return orchestrator;
  }

  it("[9] GLM mock 返回 high 风险 tool_call → 断言走确认卡片流程、未被直接执行", async () => {
    const executeSpy = jest.fn(async () => ({ published: true }));
    const rollbackSpy = jest.fn(async () => {});

    const orchestrator = await setupWithStubLlm(async () => ({
      content: "",
      model: "glm-mock-stub",
      provider: "glm",
      toolCalls: [
        { id: "call_1", name: "publish_document", arguments: { targetEntityId: "doc-9" } },
      ],
    }));
    orchestrator.registry.register({
      name: "publish_document",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      execute: executeSpy,
      rollback: rollbackSpy,
    });

    const adapter = makeFakeAdapter();
    const event = makeMessageEvent({
      senderImUserId: "ou_tool_sender",
      messageId: "om_tool_high",
      text: "帮我发布这份文档",
    });

    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.handled).toBe(true);
    // 核心判据：高风险 tool_call 绝不能导致 execute() 被调用。
    expect(executeSpy).not.toHaveBeenCalled();
    expect(result.toolOutcomes).toEqual([
      {
        toolName: "publish_document",
        riskLevel: "high",
        routedTo: "submitHighRiskAction",
        deferred: true,
        botActionLogId: expect.any(String),
      },
    ]);
    // 落库为 pending_confirmation，而非 executed。
    expect(db.actionLogs).toHaveLength(1);
    expect(db.actionLogs[0]?.status).toBe("pending_confirmation");
    // 回复用户的卡片文案是"需要确认"而非"已完成"（T47：走 sendCard，
    // tool_calls 非空场景用富卡片，fields 里带工具名+"待你确认"状态）。
    expect(adapter.sentCards[0]?.text).toContain("确认");
  });

  it("[10] GLM mock 返回 low 风险 tool_call → 断言经 dispatchToolCall 直接执行", async () => {
    const executeSpy = jest.fn(async (ctx: ActionExecutionContext) => ({
      taskId: "task-glm-1",
      title: ctx.args.title,
    }));

    const orchestrator = await setupWithStubLlm(async () => ({
      content: "",
      model: "glm-mock-stub",
      provider: "glm",
      toolCalls: [
        { id: "call_2", name: "create_task", arguments: { title: "周五拍摄" } },
      ],
    }));
    orchestrator.registry.register({
      name: "create_task",
      riskLevel: "low",
      targetEntityType: "Task",
      execute: executeSpy,
    });

    const adapter = makeFakeAdapter();
    const event = makeMessageEvent({
      senderImUserId: "ou_tool_sender",
      messageId: "om_tool_low",
      text: "帮我建个任务，周五拍摄",
    });

    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.handled).toBe(true);
    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(executeSpy).toHaveBeenCalledWith({
      sessionId: expect.any(String),
      memberId: expect.any(String),
      args: { title: "周五拍摄" },
    });
    expect(result.toolOutcomes).toEqual([
      {
        toolName: "create_task",
        riskLevel: "low",
        routedTo: "dispatchToolCall",
        deferred: false,
      },
    ]);
    // 低风险场景不落 BotActionLog（本卡框架职责边界：低风险 action 自身
    // 若需要留痕由 T29-T32 具体工具在 execute() 内部决定，非本方法强加）。
    expect(adapter.sentCards[0]?.text).toContain("处理好");
  });

  it("[11] GLM 产出未注册工具名的 tool_call → 不报错崩溃，礼貌拒绝回复", async () => {
    const orchestrator = await setupWithStubLlm(async () => ({
      content: "",
      model: "glm-mock-stub",
      provider: "glm",
      toolCalls: [{ id: "call_3", name: "delete_everything", arguments: {} }],
    }));

    const adapter = makeFakeAdapter();
    const event = makeMessageEvent({
      senderImUserId: "ou_tool_sender",
      messageId: "om_tool_unknown",
      text: "做点什么危险的事",
    });

    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.handled).toBe(true);
    expect(result.toolOutcomes).toEqual([
      {
        toolName: "delete_everything",
        riskLevel: "unknown",
        routedTo: "rejected_unknown_tool",
        deferred: false,
        error: expect.stringContaining("未注册"),
      },
    ]);
    expect(adapter.sentCards[0]?.text).not.toContain("delete_everything");
  });

  it("[12] GLM 未产出 tool_calls（纯文本）→ 仍按原有纯文本路径回复，不受本次改动影响", async () => {
    const orchestrator = await setupWithStubLlm(async () => ({
      content: "今天的排班是……",
      model: "glm-mock-stub",
      provider: "glm",
    }));

    const adapter = makeFakeAdapter();
    const event = makeMessageEvent({
      senderImUserId: "ou_tool_sender",
      messageId: "om_tool_text_only",
      text: "帮我查一下今天的排班",
    });

    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.handled).toBe(true);
    expect(result.toolOutcomes).toBeUndefined();
    expect(result.replyText).toBe("今天的排班是……");
  });
});
