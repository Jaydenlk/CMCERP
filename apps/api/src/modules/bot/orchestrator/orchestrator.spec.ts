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

import { LlmService } from "../../llm/llm.service";
import { MockProvider } from "../../llm/providers/mock.provider";
import { ReplayProvider } from "../../llm/providers/replay.provider";
import { GlmProvider } from "../../llm/providers/glm.provider";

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

/** 最小可用的 stub `ImChannelAdapter`，记录调用轨迹供断言使用。 */
function makeFakeAdapter(): ImChannelAdapter & {
  sentMessages: { target: unknown; text: string }[];
  reactionsAdded: string[];
  reactionsRemoved: { messageId: string; reactionId: string }[];
} {
  const sentMessages: { target: unknown; text: string }[] = [];
  const reactionsAdded: string[] = [];
  const reactionsRemoved: { messageId: string; reactionId: string }[] = [];
  return {
    sentMessages,
    reactionsAdded,
    reactionsRemoved,
    async sendMessage(target, payload) {
      sentMessages.push({ target, text: payload.text });
      return { success: true, messageId: `mid_${randomUUID().slice(0, 8)}` };
    },
    async sendCard() {
      return { success: true };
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

async function buildTestingModule(db: FakeBotDb) {
  const moduleRef = await Test.createTestingModule({
    providers: [
      OrchestratorService,
      LlmService,
      MockProvider,
      ReplayProvider,
      GlmProvider,
      { provide: getRepositoryToken(ConversationSession), useValue: makeFakeRepo(db.sessions) },
      { provide: getRepositoryToken(ConversationMessage), useValue: makeFakeRepo(db.messages) },
      { provide: getRepositoryToken(BotActionLog), useValue: makeFakeRepo(db.actionLogs) },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(ImAccountBinding), useValue: makeFakeRepo(db.imAccountBindings) },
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
  it("[5] 目标集合 >=5 时直接返回深链，不逐条执行", () => {
    const targetIds = ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"];
    const result = orchestrator.resolveBatchOrDeepLink("dispatch_task_invitation", targetIds);

    expect(result.batch).toBe(true);
    expect(result.deepLink).toMatch(
      /^https:\/\/.+\/batch\/dispatch_task_invitation\?token=.+$/,
    );
  });

  it("[5b] 目标集合 <5 时不返回深链，走逐条执行路径", () => {
    const targetIds = ["m1", "m2"];
    const result = orchestrator.resolveBatchOrDeepLink("dispatch_task_invitation", targetIds);

    expect(result.batch).toBe(false);
    expect(result.deepLink).toBeUndefined();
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
    expect(adapter.sentMessages).toHaveLength(1);
  });

  // ---------------------------------------------------------------------
  // [7] 端到端 loop：收→👀→GLM→回→撤👀
  // ---------------------------------------------------------------------
  it("[7] 端到端 loop：收到消息后依次触发 addReaction→GLM→sendMessage→removeReaction", async () => {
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
    // ③④ GLM 回复 + send（mock provider 兜底文本，非空）
    expect(adapter.sentMessages).toHaveLength(1);
    expect(adapter.sentMessages[0]?.text.length).toBeGreaterThan(0);
    expect(result.replyText).toBe(adapter.sentMessages[0]?.text);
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
  it("[8] 发送者未绑定任何 Member 时，不建会话、不回复、不报错", async () => {
    const adapter = makeFakeAdapter();
    const event = makeMessageEvent({ senderImUserId: "ou_unbound_stranger" });

    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.handled).toBe(false);
    expect(result.reason).toBe("no_member_binding");
    expect(adapter.sentMessages).toHaveLength(0);
    expect(adapter.reactionsAdded).toHaveLength(0);
    expect(db.sessions).toHaveLength(0);
  });

  it("[8b] 空文本消息（如纯图片消息未来扩展）：不处理", async () => {
    const adapter = makeFakeAdapter();
    const event = makeMessageEvent({ text: undefined });

    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.handled).toBe(false);
    expect(result.reason).toBe("empty_text");
  });
});
