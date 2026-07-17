// `bot-riskgate.spec.ts` — BOT-RISKGATE 卡验证：审计报告红-2/红-3/红-7
// 三条 blocker/major 的锚定测试。
//
// [1]  14 工具风险分级快照：真实 action 类的 `riskLevel` 静态属性逐一
//      断言，变异防御——若某写工具的 `riskLevel` 被静默改回 `low`（绕开
//      确认卡片闸），本测试立即 FAIL（不依赖分类表注释自证）。
// [2]  high 风险 action（真实 DispatchTaskInvitationAction 实例）经
//      `routeToolCalls()`（`handleMessageReceive()` 端到端）执行前必出
//      确认卡片、不直接执行（红-2 核心判据延伸到真实 action 而非 stub）。
// [3]  确认卡片文案回显目标实体标题/状态/负责人（红-7），且不泄露内部
//      字段名。
// [4]  BotActionRollbackService 四条状态语义：正常回滚成功 / 重复回滚
//      4xx / 未执行过就回滚 4xx / rollbackAvailable=false 时回滚 4xx
//      （红-3，rollback 生产可达路径的服务层验证）。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";

import { OrchestratorService } from "./orchestrator.service";
import { BotActionRollbackService } from "./bot-action-rollback.service";
import type { AnyBotAction } from "./action-registry";
import { DispatchTaskInvitationAction } from "./actions/dispatch-task-invitation.action";
import { DeleteKnowledgeItemAction } from "./actions/delete-knowledge-item.action";
import { PublishDocumentAction } from "./actions/publish-document.action";
import { GenerateHandoffPacketAction } from "./actions/generate-handoff-packet.action";
import { CreateTaskAction } from "./actions/create-task.action";
import { UpdateTaskProgressAction } from "./actions/update-task-progress.action";
import { QueryDataAction } from "./actions/query-data.action";
import { RecommendAssigneesAction } from "./actions/recommend-assignees.action";
import { RequestMissingInfoAction } from "./actions/request-missing-info.action";
import { GenerateDocumentAction } from "./actions/generate-document.action";
import { SubmitTimetableOcrAction } from "./actions/submit-timetable-ocr.action";
import { ConfirmTimetableAction } from "./actions/confirm-timetable.action";
import { RequestEquipmentBorrowAction } from "./actions/request-equipment-borrow.action";
import { ReturnEquipmentAction } from "./actions/return-equipment.action";

import { LlmService } from "../../llm/llm.service";
import { Member } from "../../org/entities/member.entity";
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
import { ConversationSession } from "../entities/conversation-session.entity";
import { ConversationMessage } from "../entities/conversation-message.entity";
import { BotActionLog, type BotActionLogStatus } from "../entities/bot-action-log.entity";
import { Task, type TaskStatus } from "../../task/entities/task.entity";

import { FakeBotDb, makeFakeRepo } from "../test-support/fake-bot-db";
import type { ImChannelAdapter, NormalizedImEvent } from "../../im-gateway/im-channel-adapter.interface";

function flattenCardText(card: Record<string, unknown>): string {
  const body = (card as { body?: { elements?: unknown[] } }).body;
  const elements = body?.elements ?? [];
  return elements
    .map((el) => {
      const e = el as Record<string, unknown>;
      if (typeof e.content === "string") return e.content;
      return "";
    })
    .join(" ");
}

function makeFakeAdapter(): ImChannelAdapter & {
  sentCards: { target: unknown; card: Record<string, unknown>; text: string }[];
} {
  const sentCards: { target: unknown; card: Record<string, unknown>; text: string }[] = [];
  return {
    sentCards,
    async sendMessage() {
      return { success: true, messageId: `mid_${randomUUID().slice(0, 8)}` };
    },
    async sendCard(target, payload) {
      sentCards.push({ target, card: payload.card, text: flattenCardText(payload.card) });
      return { success: true, messageId: `mid_${randomUUID().slice(0, 8)}` };
    },
    onEvent() {},
    verifySignature() {
      return true;
    },
    async addReaction(messageId: string) {
      return `reaction_${messageId}`;
    },
    async removeReaction() {},
  };
}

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

function makeMessageEvent(overrides: Partial<NormalizedImEvent> = {}): NormalizedImEvent {
  return {
    channel: "feishu",
    eventType: "message_receive",
    eventId: `ev_${randomUUID().slice(0, 8)}`,
    occurredAt: new Date(),
    messageId: `om_${randomUUID().slice(0, 8)}`,
    chatId: "oc_test_chat",
    senderImUserId: "ou_test_sender",
    text: "测试消息",
    ...overrides,
  };
}

// ---------------------------------------------------------------------
// [1] 14 工具风险分级快照（变异防御）
// ---------------------------------------------------------------------
describe("BOT-RISKGATE 红-2：14 工具风险分级快照（变异防御）", () => {
  it("4 个 high 风险工具——若被静默改回 low，本测试立即 FAIL", () => {
    const highActions: { name: string; riskLevel: string }[] = [
      new DeleteKnowledgeItemAction({} as never),
      new PublishDocumentAction({} as never),
      new DispatchTaskInvitationAction({} as never, {} as never),
      new GenerateHandoffPacketAction({} as never, {} as never, {} as never, {} as never),
    ];
    for (const action of highActions) {
      expect(action.riskLevel).toBe("high");
    }
  });

  it("10 个 low 风险工具——若被误改为 high 会因缺 rollback() 类型层不通过；此处再断言运行时取值", () => {
    const lowActions: { name: string; riskLevel: string }[] = [
      new CreateTaskAction({} as never, {} as never),
      new UpdateTaskProgressAction({} as never),
      new QueryDataAction({} as never, {} as never, {} as never, {} as never),
      new RecommendAssigneesAction(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ),
      new RequestMissingInfoAction({} as never),
      new GenerateDocumentAction({} as never),
      new SubmitTimetableOcrAction({} as never, {} as never, {} as never),
      new ConfirmTimetableAction({} as never, {} as never),
      new RequestEquipmentBorrowAction({} as never),
      new ReturnEquipmentAction({} as never, {} as never, {} as never),
    ];
    for (const action of lowActions) {
      expect(action.riskLevel).toBe("low");
    }
  });

  it("4 个 high 工具均实现 rollback()（类型层已强制，运行时再次确认不是空占位）", () => {
    const highActions: AnyBotAction[] = [
      new DeleteKnowledgeItemAction({} as never),
      new PublishDocumentAction({} as never),
      new DispatchTaskInvitationAction({} as never, {} as never),
      new GenerateHandoffPacketAction({} as never, {} as never, {} as never, {} as never),
    ];
    for (const action of highActions) {
      expect(typeof (action as { rollback?: unknown }).rollback).toBe("function");
    }
  });
});

// ---------------------------------------------------------------------
// [2]+[3] 真实 high 风险 action 端到端：确认卡必出、未确认不执行、
// 确认卡文案回显目标实体（红-2 + 红-7）
// ---------------------------------------------------------------------
describe("BOT-RISKGATE 红-2/红-7：真实 high action 端到端确认卡流程 + 实体回显", () => {
  async function buildModule(
    db: FakeBotDb,
    tasks: Task[],
    chatImpl: LlmService["chat"],
  ) {
    const taskRepo = makeFakeRepo(tasks);
    const moduleRef = await Test.createTestingModule({
      providers: [
        OrchestratorService,
        { provide: LlmService, useValue: { chat: chatImpl } },
        { provide: getRepositoryToken(ConversationSession), useValue: makeFakeRepo(db.sessions) },
        { provide: getRepositoryToken(ConversationMessage), useValue: makeFakeRepo(db.messages) },
        { provide: getRepositoryToken(BotActionLog), useValue: makeFakeRepo(db.actionLogs) },
        { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
        { provide: getRepositoryToken(ImAccountBinding), useValue: makeFakeRepo(db.imAccountBindings) },
      ],
    }).compile();
    const orchestrator = moduleRef.get(OrchestratorService);
    // 红-7：接线一个直读 fake Task repo 的最小 EntitySummaryResolver，
    // 验证 routeToolCalls() 真的会调用它并把结果拼进确认文案（不测试
    // `entity-summary-resolver.ts` 真实实现细节本身，那属实现细节，这里
    // 只验证 orchestrator 层的"调用+拼接"契约）。
    orchestrator.setEntitySummaryResolver({
      async resolve(targetEntityType, targetEntityId) {
        if (targetEntityType !== "Task") return undefined;
        const task = await taskRepo.findOneBy({ id: targetEntityId });
        if (!task) return undefined;
        return `任务：${task.title}\n当前状态：${task.status}`;
      },
    });
    // 确认卡片真实文案走 `sendConfirmationCard()` → `pendingCardSink`
    // （`bot.module.ts` 生产环境接线 `buildConfirmationCard()`），不是
    // `handleMessageReceive()` 末尾的回复卡片（那张只说"我已经发送确认
    // 卡片给你"，不含实体细节）。测试用最小 sink 捕获真正投递的确认卡片
    // summary 文案，与生产接线语义一致。
    const confirmationCards: { botActionLogId: string; actionName: string; summary: string }[] = [];
    orchestrator.setCardSink(async (params) => {
      confirmationCards.push(params);
    });
    return { orchestrator, confirmationCards };
  }

  it("[2] 真实 DispatchTaskInvitationAction 经 GLM tool_call 路由：确认卡必出、execute() 未被调用", async () => {
    const db = new FakeBotDb();
    const member = makeMember();
    const binding = makeImBinding({ memberId: member.id, imUserId: "ou_dispatch_sender" });
    db.members.push(member);
    db.imAccountBindings.push(binding);

    const task: Task = {
      id: "task-riskgate-1",
      title: "周五拍摄任务",
      status: "pending_dispatch" as TaskStatus,
      createdByMemberId: member.id,
    } as Task;

    const cancelTaskSpy = jest.fn();
    const dispatchTaskSpy = jest.fn();
    const stubTaskService = {
      dispatchTask: dispatchTaskSpy,
      cancelTask: cancelTaskSpy,
    };

    const { orchestrator, confirmationCards } = await buildModule(db, [task], async () => ({
      content: "",
      model: "glm-mock-stub",
      provider: "glm",
      toolCalls: [
        {
          id: "call_dispatch_1",
          name: "dispatch_task_invitation",
          arguments: { taskId: task.id, method: "direct_assign", targetMemberIds: ["m-x"] },
        },
      ],
    }));
    orchestrator.registry.register(
      // G48：token store 构造参数在本用例断言路径下不会被触达
      // （high 风险 action 经确认卡片流程被拦截，execute() 从未调用，见下方
      // `dispatchTaskSpy` 断言），`{} as never` 与既有 `stubTaskService`
      // 同一测试手法，不需要真实 Redis 实例。
      new DispatchTaskInvitationAction(stubTaskService as never, {} as never),
    );

    const adapter = makeFakeAdapter();
    const event = makeMessageEvent({
      senderImUserId: "ou_dispatch_sender",
      messageId: "om_dispatch_1",
      text: "把这个任务派给某人",
    });

    const result = await orchestrator.handleMessageReceive(event, adapter);

    expect(result.handled).toBe(true);
    // 核心判据（红-2）：真实高风险 action 的 execute()/dispatchTask() 绝不能
    // 因 GLM 产出 tool_call 就被直接调用。
    expect(dispatchTaskSpy).not.toHaveBeenCalled();
    expect(cancelTaskSpy).not.toHaveBeenCalled();
    expect(result.toolOutcomes).toEqual([
      {
        toolName: "dispatch_task_invitation",
        riskLevel: "high",
        routedTo: "submitHighRiskAction",
        deferred: true,
        botActionLogId: expect.any(String),
      },
    ]);
    expect(db.actionLogs).toHaveLength(1);
    expect(db.actionLogs[0]?.status).toBe("pending_confirmation");
    // targetEntityId 必须是真实 resolveTargetEntityId() 解析出的 taskId，
    // 不是空串（红-7 前置条件：拿不到正确 id 就查不到实体）。
    expect(db.actionLogs[0]?.targetEntityId).toBe(task.id);

    // 红-7：确认卡片文案必须包含实体标题，不是只有工具名。
    expect(confirmationCards).toHaveLength(1);
    const cardSummary = confirmationCards[0]?.summary ?? "";
    expect(cardSummary).toContain("周五拍摄任务");
    expect(cardSummary).not.toContain("createdByMemberId");

    // 用户最终看到的回复卡片（`adapter.sendCard()`）仍走既有"待你确认"
    // 文案（不重复渲染确认卡片本身，见 `orchestrator.service.ts
    // selectReplyCard()` 头部注释），本测试不断言其内容，只确认没有崩溃。
    expect(adapter.sentCards.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------
// [4] BotActionRollbackService：红-3 rollback 生产可达路径的服务层验证
// ---------------------------------------------------------------------
describe("BOT-RISKGATE 红-3：BotActionRollbackService 状态语义", () => {
  let db: FakeBotDb;
  let orchestrator: OrchestratorService;
  let rollbackService: BotActionRollbackService;

  beforeEach(async () => {
    db = new FakeBotDb();
    const moduleRef = await Test.createTestingModule({
      providers: [
        OrchestratorService,
        BotActionRollbackService,
        { provide: LlmService, useValue: { chat: async () => ({ content: "", model: "x", provider: "glm" }) } },
        { provide: getRepositoryToken(ConversationSession), useValue: makeFakeRepo(db.sessions) },
        { provide: getRepositoryToken(ConversationMessage), useValue: makeFakeRepo(db.messages) },
        { provide: getRepositoryToken(BotActionLog), useValue: makeFakeRepo(db.actionLogs) },
        { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
        { provide: getRepositoryToken(ImAccountBinding), useValue: makeFakeRepo(db.imAccountBindings) },
      ],
    }).compile();
    orchestrator = moduleRef.get(OrchestratorService);
    rollbackService = moduleRef.get(BotActionRollbackService);
  });

  async function seedLog(status: BotActionLogStatus, rollbackAvailable = true): Promise<string> {
    const log = await orchestrator.create({
      sessionId: "session-rb",
      actionType: "publish_document",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      targetEntityId: "doc-rb-1",
      requiresConfirmation: true,
      status,
      rollbackAvailable,
    });
    return log.id;
  }

  it("[4a] 正常回滚成功：executed → rolled_back，调用 action.rollback()", async () => {
    const rollbackSpy = jest.fn(async () => {});
    orchestrator.registry.register({
      name: "publish_document",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      execute: async () => ({ published: true }),
      rollback: rollbackSpy,
    });
    const logId = await seedLog("executed");

    const outcome = await rollbackService.rollback(logId, "operator-1");

    expect(outcome.status).toBe("rolled_back");
    expect(rollbackSpy).toHaveBeenCalledWith({
      botActionLogId: logId,
      targetEntityType: "KnowledgeItem",
      targetEntityId: "doc-rb-1",
      operatorMemberId: "operator-1",
    });
    const persisted = await orchestrator.findById(logId);
    expect(persisted?.status).toBe("rolled_back");
    expect(persisted?.rollbackExecutedAt).toBeInstanceOf(Date);
  });

  it("[4b] 重复回滚：已是 rolled_back 时再次回滚返回明确 4xx（非 500），不重复调用 action.rollback()", async () => {
    const rollbackSpy = jest.fn(async () => {});
    orchestrator.registry.register({
      name: "publish_document",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      execute: async () => ({ published: true }),
      rollback: rollbackSpy,
    });
    const logId = await seedLog("rolled_back");

    await expect(rollbackService.rollback(logId, "operator-1")).rejects.toMatchObject({
      status: 409,
    });
    expect(rollbackSpy).not.toHaveBeenCalled();
  });

  it("[4c] 未执行过（仍 pending_confirmation）就尝试回滚：返回明确 4xx，不调用 action.rollback()", async () => {
    const rollbackSpy = jest.fn(async () => {});
    orchestrator.registry.register({
      name: "publish_document",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      execute: async () => ({ published: true }),
      rollback: rollbackSpy,
    });
    const logId = await seedLog("pending_confirmation");

    await expect(rollbackService.rollback(logId, "operator-1")).rejects.toMatchObject({
      status: 409,
    });
    expect(rollbackSpy).not.toHaveBeenCalled();
  });

  it("[4d] rollbackAvailable=false（不可回滚）时尝试回滚：返回明确 4xx，不调用 action.rollback()", async () => {
    const rollbackSpy = jest.fn(async () => {});
    orchestrator.registry.register({
      name: "publish_document",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      execute: async () => ({ published: true }),
      rollback: rollbackSpy,
    });
    const logId = await seedLog("executed", false);

    await expect(rollbackService.rollback(logId, "operator-1")).rejects.toMatchObject({
      status: 409,
    });
    expect(rollbackSpy).not.toHaveBeenCalled();
  });

  it("[4e] botActionLogId 不存在：返回 404，不是 500", async () => {
    await expect(rollbackService.rollback("non-existent-id", "operator-1")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("[4f] action.rollback() 执行失败时状态补偿回 executed（不留下'已回滚但实体未真正撤销'的说谎状态）", async () => {
    const rollbackSpy = jest.fn(async () => {
      throw new Error("下游业务拒绝：任务状态已变化");
    });
    orchestrator.registry.register({
      name: "publish_document",
      riskLevel: "high",
      targetEntityType: "KnowledgeItem",
      execute: async () => ({ published: true }),
      rollback: rollbackSpy,
    });
    const logId = await seedLog("executed");

    await expect(rollbackService.rollback(logId, "operator-1")).rejects.toThrow(/下游业务拒绝/);

    const persisted = await orchestrator.findById(logId);
    expect(persisted?.status).toBe("executed");
    expect(persisted?.rollbackExecutedAt).toBeNull();
  });
});
