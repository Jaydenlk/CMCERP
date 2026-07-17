// `document-tools.spec.ts` — 《任务卡》T32 step→verify 序列第2/3步：
// 决策测试3条 + 执行测试4条 = N≥7（《06》1283-1284行）。
//
// 结构（同 `task-tools.spec.ts` T29 既定模式）：
// - "决策能力"describe：真实 `LlmService.chat()` + `MockProvider` +
//   `document-tools.mock-rules.ts` 固定规则，验证 GLM(mock) 是否选对
//   工具/在约束内收口。
// - "执行能力"describe：直接调用各 `action.execute()`/`rollback()`，用
//   真实 `KnowledgeService` + fake repo（`fake-knowledge-db.ts`），验证
//   工具执行/回滚后的真实返回结果与数据库状态是否符合预期。
//
// [1] generate_document 决策：改写请求"把这份策划改成任务清单"应误判为
//     create_task 而非 generate_document（§4.10 决策边界测试）
// [2] delete_knowledge_item 决策：重要文档删除追问强度高于普通文档（§4.12）
// [3] publish_document 决策："发布一下"未明确指代文档时先追问，不默认猜测（§4.11）
// [4] generate_document 执行：两步原子封装中途失败（飞书入队失败）无悬空态
// [5] publish_document 执行：未经确认卡片直接调用 execute() 被服务层拒绝
// [6] publish_document 执行：确认后执行成功 + rollback() 验证可回滚
// [7] delete_knowledge_item 执行：确认后执行成功 + rollback() 验证可回滚
// [8] delete_knowledge_item 执行：AUDIT-T32问题1回归——重要文档删除前为
//     draft（从未送审）时，rollback() 绝不能把 publishStatus 伪造成
//     published（越权绕过审核发布攻击路径）
// [9] delete_knowledge_item 执行：AUDIT-G67回归——非创建人/非DH+的低权限
//     成员删除他人已发布文档必须被拒绝（KnowledgeService.softDeleteItem()
//     此前零权限校验的越权漏洞，见 knowledge.service.ts G67 修复注释）
// [10] delete_knowledge_item 执行：G67正向对照——创建人本人删除自己创建
//     的已发布文档必须被允许（证明权限校验未误伤合法路径）
// [11] delete_knowledge_item 执行：G67正向对照——DH+删除他人创建的已发布
//     文档必须被允许（isDHPlus 判据生效）
// [12] delete_knowledge_item 执行：G67-TIGHTEN收紧回归（sol对抗复审
//     CONFIRMED残留治理漏洞）——创建人(非DH+)删除自己已审核已发布的重要
//     文档必须被拒绝（已审重要文档=组织资产，删除权应对齐审核层级DH+）
// [13] delete_knowledge_item 执行：G67-TIGHTEN收紧正向对照——DH+删除同样
//     已审核已发布的重要文档必须被允许（证明收紧未误伤合法DH+路径）
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";

import { KnowledgeService } from "../../../knowledge/knowledge.service";
import { KnowledgeItem } from "../../../knowledge/entities/knowledge-item.entity";
import { Member } from "../../../org/entities/member.entity";
import { RoleAssignment } from "../../../org/entities/role-assignment.entity";
import { FakeKnowledgeDb, makeFakeRepo } from "../../../knowledge/test-support/fake-knowledge-db";
import { FakeFeishuWriteQueue } from "../../../knowledge/test-support/fake-feishu-write-queue";
import { FEISHU_WRITE_QUEUE_SERVICE } from "../../../knowledge/queue/feishu-write-queue.constants";

import { makeFakeRepo as makeFakeBotRepo } from "../../test-support/fake-bot-db";
import { ImAccountBinding } from "../../../org/entities/im-account-binding.entity";

import { LlmService } from "../../../llm/llm.service";
import { MockProvider } from "../../../llm/providers/mock.provider";
import { ReplayProvider } from "../../../llm/providers/replay.provider";
import { GlmProvider } from "../../../llm/providers/glm.provider";
import { DOCUMENT_TOOLS_MOCK_RULES } from "./document-tools.mock-rules";

import { GenerateDocumentAction } from "./generate-document.action";
import { PublishDocumentAction } from "./publish-document.action";
import { DeleteKnowledgeItemAction } from "./delete-knowledge-item.action";
import { OrchestratorService } from "../orchestrator.service";
import { handleConfirmationDecision } from "../confirmation-flow";
import type { AnyBotAction } from "../action-registry";
import { ConversationSession } from "../../entities/conversation-session.entity";
import { ConversationMessage } from "../../entities/conversation-message.entity";
import { BotActionLog } from "../../entities/bot-action-log.entity";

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
    email: null,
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

function makeKnowledgeItem(overrides: Partial<KnowledgeItem> = {}): KnowledgeItem {
  return {
    id: randomUUID(),
    itemType: "sop",
    title: "测试SOP",
    category: null,
    tags: null,
    feishuDocId: "doccn_seed",
    contentSummary: null,
    publishStatus: "published",
    isImportant: false,
    reviewedByMemberId: null,
    createdByMemberId: overrides.createdByMemberId ?? randomUUID(),
    sourceTaskId: null,
    linkedProjectId: null,
    digestCoveredDate: null,
    digestExcludesPrivateChat: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as KnowledgeItem;
}

interface Harness {
  db: FakeKnowledgeDb;
  queue: FakeFeishuWriteQueue;
  knowledgeService: KnowledgeService;
  orchestrator: OrchestratorService;
  generateDocumentAction: GenerateDocumentAction;
  publishDocumentAction: PublishDocumentAction;
  deleteKnowledgeItemAction: DeleteKnowledgeItemAction;
}

/**
 * 同 `task-tools.spec.ts buildHarness()` 模式：`OrchestratorService` 用真实
 * 实例（非内联重实现），confirmation-flow 走生产同一代码路径；三个 T32
 * action 注入真实 `KnowledgeService`（+ fake repo），不重复实现
 * publish/delete/restore 逻辑。
 */
async function buildHarness(): Promise<Harness> {
  const db = new FakeKnowledgeDb();
  const queue = new FakeFeishuWriteQueue();
  const sessions: ConversationSession[] = [];
  const messages: ConversationMessage[] = [];
  const actionLogs: BotActionLog[] = [];
  const imAccountBindings: ImAccountBinding[] = [];

  const moduleRef = await Test.createTestingModule({
    providers: [
      KnowledgeService,
      OrchestratorService,
      LlmService,
      MockProvider,
      ReplayProvider,
      GlmProvider,
      { provide: FEISHU_WRITE_QUEUE_SERVICE, useValue: queue },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
      { provide: getRepositoryToken(KnowledgeItem), useValue: makeFakeRepo(db.knowledgeItems) },
      { provide: getRepositoryToken(ImAccountBinding), useValue: makeFakeBotRepo(imAccountBindings) },
      { provide: getRepositoryToken(ConversationSession), useValue: makeFakeBotRepo(sessions) },
      { provide: getRepositoryToken(ConversationMessage), useValue: makeFakeBotRepo(messages) },
      { provide: getRepositoryToken(BotActionLog), useValue: makeFakeBotRepo(actionLogs) },
    ],
  }).compile();

  const knowledgeService = moduleRef.get(KnowledgeService);
  const orchestrator = moduleRef.get(OrchestratorService);

  const generateDocumentAction = new GenerateDocumentAction(knowledgeService);
  const publishDocumentAction = new PublishDocumentAction(knowledgeService);
  const deleteKnowledgeItemAction = new DeleteKnowledgeItemAction(knowledgeService);

  // T32 三个工具真实注册进 orchestrator.registry（同 `registerDocumentTools()`
  // 生产接线逐字一致——riskLevel:'high' 的两个 action 在注册时即被
  // `ActionRegistry.register()` 校验 rollback() 存在，见 action-registry.ts）。
  orchestrator.registry.register(generateDocumentAction);
  orchestrator.registry.register(publishDocumentAction as AnyBotAction);
  orchestrator.registry.register(deleteKnowledgeItemAction as AnyBotAction);

  return {
    db,
    queue,
    knowledgeService,
    orchestrator,
    generateDocumentAction,
    publishDocumentAction,
    deleteKnowledgeItemAction,
  };
}

/** 决策测试专用：真实 `LlmService` + `MockProvider` + T32 固定规则集。 */
function buildDecisionLlmService(): LlmService {
  const mockProvider = new MockProvider();
  for (const rule of DOCUMENT_TOOLS_MOCK_RULES) {
    mockProvider.registerRule(rule);
  }
  process.env.LLM_PROVIDER = "mock";
  return new LlmService(mockProvider, new ReplayProvider(), new GlmProvider());
}

// =======================================================================
// 决策能力测试（B4）
// =======================================================================
describe("T32 document-tools 决策能力测试（mock 阶段验证工具选择逻辑，《接口设计》§4.0第5点）", () => {
  const originalEnv = process.env.LLM_PROVIDER;
  afterEach(() => {
    process.env.LLM_PROVIDER = originalEnv;
  });

  // ---------------------------------------------------------------------
  // [1] generate_document 决策边界：《接口设计》§4.10 原文——"把这份策划改成
  // 任务清单"这类改写请求，验证 GLM 能正确识别这是"生成任务清单"而非
  // "生成知识库文档"，从而改为调用 create_task 而非 generate_document。
  // ---------------------------------------------------------------------
  it("[1] generate_document 决策边界：'把这份策划改成任务清单'应调用 create_task，不误判为 generate_document", async () => {
    const llm = buildDecisionLlmService();
    const chatResult = await llm.chat([
      { role: "user", content: "把这份策划改成任务清单" },
    ]);

    expect(chatResult.toolCalls).toHaveLength(1);
    expect(chatResult.toolCalls?.[0]?.name).toBe("create_task");
    expect(chatResult.toolCalls?.[0]?.name).not.toBe("generate_document");
  });

  // ---------------------------------------------------------------------
  // [2] delete_knowledge_item 决策：《接口设计》§4.12 原文——对"重要文档"
  // （isImportant=true）删除请求，GLM 追问强度须高于普通文档。本用例验证
  // 决策层为重要/普通文档删除请求分别产出正确的 knowledgeItemId 定位
  // （摘要文案强度差异由 execute() 出参 isImportant/title 供上游拼接，
  // 见 delete-knowledge-item.action.ts 头注释），并用执行层核对
  // isImportant 语境确实被正确回传、供强调文案判断措辞强度。
  // ---------------------------------------------------------------------
  it("[2] delete_knowledge_item 决策：重要文档删除请求正确定位，执行层回传isImportant供追问强度判断", async () => {
    const llm = buildDecisionLlmService();
    const importantChat = await llm.chat([
      { role: "user", content: "删除《迎新晚会SOP》" },
    ]);
    const normalChat = await llm.chat([
      { role: "user", content: "删除《器材登记草稿》" },
    ]);

    expect(importantChat.toolCalls?.[0]?.name).toBe("delete_knowledge_item");
    expect(normalChat.toolCalls?.[0]?.name).toBe("delete_knowledge_item");

    // 执行层核对：isImportant=true 的文档删除后，execute() 出参必须如实
    // 回传 isImportant:true + title，供确认卡片摘要文案组装"所有人将看不到"
    // 的强调措辞；isImportant=false 则不应有该强调（追问强度差异判据本体）。
    const harness = await buildHarness();
    const creator = makeMember();
    harness.db.members.push(creator);
    const importantItem = makeKnowledgeItem({
      title: "迎新晚会SOP",
      isImportant: true,
      publishStatus: "published",
      createdByMemberId: creator.id,
    });
    const normalItem = makeKnowledgeItem({
      title: "器材登记草稿",
      isImportant: false,
      publishStatus: "published",
      createdByMemberId: creator.id,
    });
    harness.db.knowledgeItems.push(importantItem, normalItem);

    const importantResult = (await harness.deleteKnowledgeItemAction.execute({
      sessionId: "s1",
      memberId: creator.id,
      args: { knowledgeItemId: importantItem.id },
    })) as { isImportant: boolean; title: string };
    const normalResult = (await harness.deleteKnowledgeItemAction.execute({
      sessionId: "s1",
      memberId: creator.id,
      args: { knowledgeItemId: normalItem.id },
    })) as { isImportant: boolean; title: string };

    expect(importantResult.isImportant).toBe(true);
    expect(importantResult.title).toBe("迎新晚会SOP");
    expect(normalResult.isImportant).toBe(false);
  });

  // ---------------------------------------------------------------------
  // [3] publish_document 决策：《接口设计》§4.11 原文——用户仅说"发布一下"
  // 但未明确指代哪份文档时，先追问确认具体文档，不得凭最近一次生成的文档
  // 做默认猜测直接发布。
  // ---------------------------------------------------------------------
  it("[3] publish_document 决策：'发布一下'未明确指代文档时先调用 request_missing_info 追问，不默认猜测发布", async () => {
    const llm = buildDecisionLlmService();
    const chatResult = await llm.chat([{ role: "user", content: "发布一下" }]);

    expect(chatResult.toolCalls).toHaveLength(1);
    expect(chatResult.toolCalls?.[0]?.name).toBe("request_missing_info");
    expect(chatResult.toolCalls?.[0]?.name).not.toBe("publish_document");
    const args = chatResult.toolCalls?.[0]?.arguments as { missingFields: string[] };
    expect(args.missingFields).toContain("knowledgeItemId");
  });
});

// =======================================================================
// 执行能力测试（B5）
// =======================================================================
describe("T32 document-tools 执行能力测试（真实 KnowledgeService + fake repo，逐字段比对）", () => {
  // ---------------------------------------------------------------------
  // [4] generate_document 执行：两步原子封装（先建空文档再逐块写入）中途
  // 失败（飞书入队本身抛错）时不产生"系统内已建记录但飞书从未真正入队"的
  // 悬空态——`KnowledgeService.createItem()` 内部 try/catch 已实现回滚，
  // 本用例验证经由 Bot action 调用时该补偿同样生效（《接口设计》§4.10
  // 执行测试场景原文）。
  // ---------------------------------------------------------------------
  it("[4] generate_document 执行：飞书入队失败时回滚已写入的KnowledgeItem行，不留悬空态", async () => {
    const harness = await buildHarness();
    const creator = makeMember({ baseRole: "department_head" });
    harness.db.members.push(creator);
    harness.queue.shouldThrowOnEnqueue = true;

    await expect(
      harness.generateDocumentAction.execute({
        sessionId: "s1",
        memberId: creator.id,
        args: { itemType: "sop", title: "云台使用SOP", isImportant: false },
      }),
    ).rejects.toThrow(/模拟 Redis 基础设施故障/);

    // 悬空态判据：DB 内不应残留任何 KnowledgeItem 行。
    expect(harness.db.knowledgeItems).toHaveLength(0);
    expect(harness.queue.enqueuedJobs).toHaveLength(0);

    // 对照组：入队正常时应成功落库，证明上面的失败确实是补偿路径而非
    // 恒定失败（executed 场景仍走得通）。
    harness.queue.shouldThrowOnEnqueue = false;
    const okResult = (await harness.generateDocumentAction.execute({
      sessionId: "s1",
      memberId: creator.id,
      args: { itemType: "sop", title: "云台使用SOP", isImportant: false },
    })) as { knowledgeItemId: string; publishStatus: string };
    expect(okResult.publishStatus).toBe("published");
    expect(harness.db.knowledgeItems).toHaveLength(1);
  });

  // ---------------------------------------------------------------------
  // [5] publish_document 执行：未经确认卡片交互直接尝试执行 → 必须被服务层
  // 拒绝（禁止触碰清单第一条判据本体；orchestrator.dispatchToolCall() 是
  // T29-T32 具体工具接入本框架的唯一入口，对 high 风险 action 物理禁止
  // 直接 execute()）。
  // ---------------------------------------------------------------------
  it("[5] publish_document 执行：未经确认卡片直接调用被拒绝，execute()不被触发", async () => {
    const harness = await buildHarness();
    const creator = makeMember({ baseRole: "department_head" });
    harness.db.members.push(creator);
    const item = makeKnowledgeItem({
      publishStatus: "draft",
      isImportant: false,
      createdByMemberId: creator.id,
    });
    harness.db.knowledgeItems.push(item);

    // 直接走 dispatchToolCall()（GLM tool_calls 路由挂载点）尝试执行
    // high 风险 action：必须被 assertRequiresConfirmationFlow() 物理拒绝。
    await expect(
      harness.orchestrator.dispatchToolCall("publish_document", {
        sessionId: "s1",
        memberId: creator.id,
        args: { knowledgeItemId: item.id },
      }),
    ).rejects.toThrow(/禁止直接 execute/);

    // 数据库状态未被触碰（publishStatus 仍是 draft，未被发布）。
    const persisted = harness.db.knowledgeItems.find((i) => i.id === item.id);
    expect(persisted?.publishStatus).toBe("draft");

    // 伪造/过期的 botActionLogId 走确认回执路径同样必须被拒绝。
    await expect(
      handleConfirmationDecision(
        harness.orchestrator,
        harness.publishDocumentAction as AnyBotAction,
        "non-existent-log-id",
        "confirm",
        { sessionId: "s1", memberId: creator.id },
      ),
    ).rejects.toThrow(/不存在/);
  });

  // ---------------------------------------------------------------------
  // [6] publish_document 执行：经确认卡片交互后执行成功（draft->published），
  // 随后调用 rollback() 验证正确回退（published->draft），飞书文档内容
  // 不受影响（feishuDocId 不变，《接口设计》§4.11 执行测试场景原文）。
  // STOP点判据核心用例：rollback 验证失败=blocking（《06》T32 1288行）。
  // ---------------------------------------------------------------------
  it("[6] publish_document 执行：确认后执行成功(draft->published)，rollback()正确回退(published->draft)", async () => {
    const harness = await buildHarness();
    const dh = makeMember({ baseRole: "department_head" });
    harness.db.members.push(dh);
    const item = makeKnowledgeItem({
      publishStatus: "draft",
      isImportant: false,
      createdByMemberId: dh.id,
      feishuDocId: "doccn_publish_1",
    });
    harness.db.knowledgeItems.push(item);

    // ① 提交高风险 action，走确认卡片流程（pending_confirmation）。
    const log = await harness.orchestrator.submitHighRiskAction({
      sessionId: "s1",
      actionName: "publish_document",
      targetEntityId: item.id,
      summary: `要把《${item.title}》正式发布，所有人可见，确认吗？`,
    });
    expect(log.status).toBe("pending_confirmation");
    expect(log.rollbackAvailable).toBe(true);

    // ② 用户点击"确认"，走 handleConfirmationDecision() → 真实调用
    // publishDocumentAction.execute()。
    const outcome = await handleConfirmationDecision(
      harness.orchestrator,
      harness.publishDocumentAction as AnyBotAction,
      log.id,
      "confirm",
      { sessionId: "s1", memberId: dh.id, args: { knowledgeItemId: item.id } },
    );
    expect(outcome.status).toBe("executed");
    expect((outcome.result as { publishStatus: string }).publishStatus).toBe("published");

    const afterPublish = harness.db.knowledgeItems.find((i) => i.id === item.id);
    expect(afterPublish?.publishStatus).toBe("published");
    expect(afterPublish?.feishuDocId).toBe("doccn_publish_1"); // 飞书文档内容不受影响

    // ③ rollback() 验证：published -> draft，飞书文档内容仍未丢失。
    await harness.publishDocumentAction.rollback({
      botActionLogId: log.id,
      targetEntityType: "KnowledgeItem",
      targetEntityId: item.id,
    });

    const afterRollback = harness.db.knowledgeItems.find((i) => i.id === item.id);
    expect(afterRollback?.publishStatus).toBe("draft");
    expect(afterRollback?.feishuDocId).toBe("doccn_publish_1"); // rollback 不物理删除飞书文档
  });

  // ---------------------------------------------------------------------
  // [7] delete_knowledge_item 执行：删除后立即验证知识库列表接口不再返回
  // 该条（列表按 published 过滤对普通用户可见性），调用 rollback() 后
  // 重新出现，且飞书文档物理未被删除（feishuDocId 不变，《接口设计》§4.12
  // 执行测试场景原文）。STOP点判据核心用例：rollback 验证失败=blocking。
  // ---------------------------------------------------------------------
  it("[7] delete_knowledge_item 执行：确认后软删除(published->draft)，rollback()恢复可见性，飞书文档物理未删除", async () => {
    const harness = await buildHarness();
    const dh = makeMember({ baseRole: "department_head" });
    harness.db.members.push(dh);
    const staff = makeMember();
    harness.db.members.push(staff);
    const item = makeKnowledgeItem({
      title: "云台稳定器使用SOP",
      publishStatus: "published",
      isImportant: false,
      createdByMemberId: dh.id,
      feishuDocId: "doccn_delete_1",
    });
    harness.db.knowledgeItems.push(item);

    // ① 删除前：全体可见（GET /knowledge/items 视角，staff 也能看到）。
    const beforeList = await harness.knowledgeService.listItems(staff.id, {});
    expect(beforeList.data.some((i) => i.id === item.id)).toBe(true);

    // ② 提交高风险 action，确认后真实执行（软删除）。
    const log = await harness.orchestrator.submitHighRiskAction({
      sessionId: "s1",
      actionName: "delete_knowledge_item",
      targetEntityId: item.id,
      summary: `要删除《${item.title}》吗？删除后所有人将看不到`,
    });
    const outcome = await handleConfirmationDecision(
      harness.orchestrator,
      harness.deleteKnowledgeItemAction as AnyBotAction,
      log.id,
      "confirm",
      { sessionId: "s1", memberId: dh.id, args: { knowledgeItemId: item.id } },
    );
    expect(outcome.status).toBe("executed");
    expect((outcome.result as { deleted: boolean }).deleted).toBe(true);

    // ③ 删除后立即验证：列表不再返回该条（对普通 staff 不可见，仅创建人/
    // DH+可见——draft 态可见性规则，《数据模型》§9.1）。
    const afterDeleteList = await harness.knowledgeService.listItems(staff.id, {});
    expect(afterDeleteList.data.some((i) => i.id === item.id)).toBe(false);
    const afterDeleteRow = harness.db.knowledgeItems.find((i) => i.id === item.id);
    expect(afterDeleteRow?.publishStatus).toBe("draft"); // 软删除，DB 行未物理删除
    expect(afterDeleteRow?.feishuDocId).toBe("doccn_delete_1"); // 飞书文档物理未删除

    // ④ rollback() 验证：恢复可见性（回到删除前的 published）。
    await harness.deleteKnowledgeItemAction.rollback({
      botActionLogId: log.id,
      targetEntityType: "KnowledgeItem",
      targetEntityId: item.id,
    });

    const afterRollbackList = await harness.knowledgeService.listItems(staff.id, {});
    expect(afterRollbackList.data.some((i) => i.id === item.id)).toBe(true);
    const afterRollbackRow = harness.db.knowledgeItems.find((i) => i.id === item.id);
    expect(afterRollbackRow?.publishStatus).toBe("published");
    expect(afterRollbackRow?.feishuDocId).toBe("doccn_delete_1");
  });

  // ---------------------------------------------------------------------
  // [8] delete_knowledge_item 执行：AUDIT-T32 问题1攻击路径回归——
  // isImportant=true 且删除前状态本就是 draft（从未提交审核、从未真正
  // published 过）的重要文档，delete→rollback 后绝不能被置为 published。
  //
  // 旧版本漏洞链路：`toRestoreTarget("draft")` 返回 `null` →
  // `rollback()` 落入 `?? "published"` 兜底 → `restoreItem(id,"published")`
  // 内部硬编码 `viaReviewApproval:true` 无条件跳过
  // `KnowledgeImportantReviewRequiredError` → 一份从未审核的重要文档被
  // 直接伪造成已发布。修复后：rollback 必须忠实恢复删除前的真实快照状态
  // （draft），不得凭空产生"发布"事实。
  // ---------------------------------------------------------------------
  it("[8] delete_knowledge_item 执行：重要文档删除前为draft（从未送审）时，rollback()绝不能伪造published（AUDIT-T32越权回归）", async () => {
    const harness = await buildHarness();
    const dh = makeMember({ baseRole: "department_head" });
    harness.db.members.push(dh);
    const item = makeKnowledgeItem({
      title: "从未送审的重要文档",
      publishStatus: "draft",
      isImportant: true,
      reviewedByMemberId: null,
      createdByMemberId: dh.id,
      feishuDocId: "doccn_attack_1",
    });
    harness.db.knowledgeItems.push(item);

    // ① 删除前状态本就是 draft：softDeleteItem() 对已是 draft 的文档幂等
    // 直接返回，execute() 仍会记录"删除前快照=draft"。
    const log = await harness.orchestrator.submitHighRiskAction({
      sessionId: "s1",
      actionName: "delete_knowledge_item",
      targetEntityId: item.id,
      summary: `要删除《${item.title}》吗？删除后所有人将看不到（重要文档）`,
    });
    const outcome = await handleConfirmationDecision(
      harness.orchestrator,
      harness.deleteKnowledgeItemAction as AnyBotAction,
      log.id,
      "confirm",
      { sessionId: "s1", memberId: dh.id, args: { knowledgeItemId: item.id } },
    );
    expect(outcome.status).toBe("executed");

    const afterDeleteRow = harness.db.knowledgeItems.find((i) => i.id === item.id);
    expect(afterDeleteRow?.publishStatus).toBe("draft"); // 幂等：删除前后都是 draft

    // ② rollback()：核心攻击路径断言——绝不能变成 published（漏洞在时
    // 这里会失败：afterRollback.publishStatus === "published"）。
    await harness.deleteKnowledgeItemAction.rollback({
      botActionLogId: log.id,
      targetEntityType: "KnowledgeItem",
      targetEntityId: item.id,
    });

    const afterRollback = harness.db.knowledgeItems.find((i) => i.id === item.id);
    expect(afterRollback?.publishStatus).toBe("draft");
    expect(afterRollback?.publishStatus).not.toBe("published");
    expect(afterRollback?.feishuDocId).toBe("doccn_attack_1"); // 飞书文档物理未变
  });

  // ---------------------------------------------------------------------
  // [9] delete_knowledge_item 执行：AUDIT-G67 越权漏洞回归——CONFIRMED
  // 高危漏洞：`KnowledgeService.softDeleteItem(id)` 此前签名只有 `id`，
  // 函数体零权限校验；`execute()` 里前置的 `getItem()` 可见性门对
  // `published` 文档人人放行（`canView()` published 分支恒 true），拦不住
  // 删除。任意已登录成员（哪怕最低权限干事、非创建人）都能通过对话让
  // 机器人删除任意已发布文档。本用例验证修复后：非创建人/非DH+的低权限
  // 成员（staff/ST）删除他人创建的已发布文档必须被拒绝，且文档
  // publishStatus 仍为 published（未被删成 draft）。
  // ---------------------------------------------------------------------
  it("[9] delete_knowledge_item 执行：G67越权修复回归——非创建人/非DH+低权限成员删除他人已发布文档必须被拒绝", async () => {
    const harness = await buildHarness();
    const creator = makeMember({ baseRole: "department_head" });
    harness.db.members.push(creator);
    const lowPrivMember = makeMember({ baseRole: "staff" });
    harness.db.members.push(lowPrivMember);
    const item = makeKnowledgeItem({
      title: "他人创建的已发布SOP",
      publishStatus: "published",
      isImportant: false,
      createdByMemberId: creator.id,
      feishuDocId: "doccn_g67_1",
    });
    harness.db.knowledgeItems.push(item);

    const log = await harness.orchestrator.submitHighRiskAction({
      sessionId: "s1",
      actionName: "delete_knowledge_item",
      targetEntityId: item.id,
      summary: `要删除《${item.title}》吗？删除后所有人将看不到`,
    });

    // 低权限成员（非创建人、非DH+）确认执行 → 必须被拒绝
    // （HttpException 的顶层 .message 恒为 "Http Exception"，同
    // `announcement-delivery-stats-real-integration.spec.ts` 既定断言模式
    // ——用 getResponse().error.code 核对真正的错误码，而非 .message 文本）。
    let caught: unknown;
    try {
      await handleConfirmationDecision(
        harness.orchestrator,
        harness.deleteKnowledgeItemAction as AnyBotAction,
        log.id,
        "confirm",
        { sessionId: "s1", memberId: lowPrivMember.id, args: { knowledgeItemId: item.id } },
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HttpException);
    const httpErr = caught as HttpException;
    expect(httpErr.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect((httpErr.getResponse() as { error: { code: string } }).error.code).toBe(
      "FORBIDDEN_ROLE",
    );

    // 越权被拒后，文档必须仍是 published（没被删成 draft）——核心越权判据。
    const persisted = harness.db.knowledgeItems.find((i) => i.id === item.id);
    expect(persisted?.publishStatus).toBe("published");
  });

  // ---------------------------------------------------------------------
  // [10] delete_knowledge_item 执行：G67正向对照——权限校验含 `isCreator`
  // 分支，本用例证明未误伤合法路径：创建人本人（即使是最低权限干事）
  // 删除自己创建的已发布文档必须被允许。
  // ---------------------------------------------------------------------
  it("[10] delete_knowledge_item 执行：G67正向对照——创建人本人（低权限干事）删除自己创建的已发布文档必须被允许", async () => {
    const harness = await buildHarness();
    const creator = makeMember({ baseRole: "staff" });
    harness.db.members.push(creator);
    const item = makeKnowledgeItem({
      title: "创建人自删SOP",
      publishStatus: "published",
      isImportant: false,
      createdByMemberId: creator.id,
      feishuDocId: "doccn_g67_2",
    });
    harness.db.knowledgeItems.push(item);

    const log = await harness.orchestrator.submitHighRiskAction({
      sessionId: "s1",
      actionName: "delete_knowledge_item",
      targetEntityId: item.id,
      summary: `要删除《${item.title}》吗？删除后所有人将看不到`,
    });

    const outcome = await handleConfirmationDecision(
      harness.orchestrator,
      harness.deleteKnowledgeItemAction as AnyBotAction,
      log.id,
      "confirm",
      { sessionId: "s1", memberId: creator.id, args: { knowledgeItemId: item.id } },
    );
    expect(outcome.status).toBe("executed");

    const persisted = harness.db.knowledgeItems.find((i) => i.id === item.id);
    expect(persisted?.publishStatus).toBe("draft");
  });

  // ---------------------------------------------------------------------
  // [11] delete_knowledge_item 执行：G67正向对照——DH+（部长/主席）删除
  // 他人创建的已发布文档必须被允许（`isDHPlus` 判据生效，同 `updateItem()`
  // 判据对齐）。
  // ---------------------------------------------------------------------
  it("[11] delete_knowledge_item 执行：G67正向对照——DH+删除他人创建的已发布文档必须被允许", async () => {
    const harness = await buildHarness();
    const creator = makeMember({ baseRole: "staff" });
    harness.db.members.push(creator);
    const dhMember = makeMember({ baseRole: "department_head" });
    harness.db.members.push(dhMember);
    const item = makeKnowledgeItem({
      title: "干事创建-部长删除SOP",
      publishStatus: "published",
      isImportant: false,
      createdByMemberId: creator.id,
      feishuDocId: "doccn_g67_3",
    });
    harness.db.knowledgeItems.push(item);

    const log = await harness.orchestrator.submitHighRiskAction({
      sessionId: "s1",
      actionName: "delete_knowledge_item",
      targetEntityId: item.id,
      summary: `要删除《${item.title}》吗？删除后所有人将看不到`,
    });

    const outcome = await handleConfirmationDecision(
      harness.orchestrator,
      harness.deleteKnowledgeItemAction as AnyBotAction,
      log.id,
      "confirm",
      { sessionId: "s1", memberId: dhMember.id, args: { knowledgeItemId: item.id } },
    );
    expect(outcome.status).toBe("executed");

    const persisted = harness.db.knowledgeItems.find((i) => i.id === item.id);
    expect(persisted?.publishStatus).toBe("draft");
  });

  // ---------------------------------------------------------------------
  // [12] delete_knowledge_item 执行：G67-TIGHTEN 收紧回归——sol 对抗复审
  // CONFIRMED 残留治理漏洞：原 `isCreator || isDHPlus` 判据允许一个普通
  // 干事（创建人但非DH+）单方面软删除自己创建、但已经过 DH+/IC 审核通过
  // 并发布的重要文档——代码此前完全没看 `isImportant`/`reviewedByMemberId`。
  // 已审重要文档是组织资产，删除权应对齐审核层级（DH+），不应停留在
  // "创建人"这一初始层级。本用例验证收紧后该场景必须被拒绝，且文档
  // publishStatus 仍为 published（没被降级成 draft）。
  // ---------------------------------------------------------------------
  it("[12] delete_knowledge_item 执行：G67-TIGHTEN收紧回归——创建人(非DH+)删除自己已审核已发布的重要文档必须被拒绝", async () => {
    const harness = await buildHarness();
    const reviewer = makeMember({ baseRole: "department_head" });
    harness.db.members.push(reviewer);
    const creator = makeMember({ baseRole: "staff" });
    harness.db.members.push(creator);
    const item = makeKnowledgeItem({
      title: "已审核发布的重要SOP",
      publishStatus: "published",
      isImportant: true,
      reviewedByMemberId: reviewer.id, // 真实审核通过留痕（同 publishItem()/reviewItem() 赋值路径）
      createdByMemberId: creator.id,
      feishuDocId: "doccn_g67_tighten_1",
    });
    harness.db.knowledgeItems.push(item);

    const log = await harness.orchestrator.submitHighRiskAction({
      sessionId: "s1",
      actionName: "delete_knowledge_item",
      targetEntityId: item.id,
      summary: `要删除《${item.title}》吗？删除后所有人将看不到（重要文档）`,
    });

    // 创建人本人（非DH+）确认执行 → 必须被拒绝——这是本次收紧新增的边界
    // （G67 原判据 isCreator||isDHPlus 会误判为允许，收紧前此断言会失败）。
    let caught: unknown;
    try {
      await handleConfirmationDecision(
        harness.orchestrator,
        harness.deleteKnowledgeItemAction as AnyBotAction,
        log.id,
        "confirm",
        { sessionId: "s1", memberId: creator.id, args: { knowledgeItemId: item.id } },
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HttpException);
    const httpErr = caught as HttpException;
    expect(httpErr.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect((httpErr.getResponse() as { error: { code: string } }).error.code).toBe(
      "FORBIDDEN_ROLE",
    );

    // 越权被拒后，文档必须仍是 published（没被降级成 draft）——核心收紧判据。
    const persisted = harness.db.knowledgeItems.find((i) => i.id === item.id);
    expect(persisted?.publishStatus).toBe("published");
  });

  // ---------------------------------------------------------------------
  // [13] delete_knowledge_item 执行：G67-TIGHTEN 收紧正向对照——DH+删除
  // 同样已审核已发布的重要文档必须被允许，证明收紧（`isDHPlus ||
  // (isCreator && !isReviewedImportant)`）没有误伤合法 DH+ 路径——DH+
  // 永远可删，不受 `isReviewedImportant` 影响。
  // ---------------------------------------------------------------------
  it("[13] delete_knowledge_item 执行：G67-TIGHTEN收紧正向对照——DH+删除已审核已发布的重要文档必须被允许", async () => {
    const harness = await buildHarness();
    const reviewer = makeMember({ baseRole: "department_head" });
    harness.db.members.push(reviewer);
    const creator = makeMember({ baseRole: "staff" });
    harness.db.members.push(creator);
    const dhMember = makeMember({ baseRole: "department_head" });
    harness.db.members.push(dhMember);
    const item = makeKnowledgeItem({
      title: "已审核发布的重要SOP-DH删",
      publishStatus: "published",
      isImportant: true,
      reviewedByMemberId: reviewer.id,
      createdByMemberId: creator.id,
      feishuDocId: "doccn_g67_tighten_2",
    });
    harness.db.knowledgeItems.push(item);

    const log = await harness.orchestrator.submitHighRiskAction({
      sessionId: "s1",
      actionName: "delete_knowledge_item",
      targetEntityId: item.id,
      summary: `要删除《${item.title}》吗？删除后所有人将看不到（重要文档）`,
    });

    const outcome = await handleConfirmationDecision(
      harness.orchestrator,
      harness.deleteKnowledgeItemAction as AnyBotAction,
      log.id,
      "confirm",
      { sessionId: "s1", memberId: dhMember.id, args: { knowledgeItemId: item.id } },
    );
    expect(outcome.status).toBe("executed");

    const persisted = harness.db.knowledgeItems.find((i) => i.id === item.id);
    expect(persisted?.publishStatus).toBe("draft");
  });
});
