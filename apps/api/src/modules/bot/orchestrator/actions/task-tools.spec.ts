// `task-tools.spec.ts` — 《任务卡》T29 step→verify 序列第4步：
// 决策能力测试（每工具至少1个复杂场景，共5条）+ 执行能力测试（每工具至少
// 1个，共5条）= N≥10（《行为纪律》§2.2 B4/B5）。
//
// 结构（呼应《行为纪律》§1第6条"AI 类接口测试证据"要求）：
// - "决策能力"describe：用真实 `LlmService.chat()` + `MockProvider` +
//   `task-tools.mock-rules.ts` 固定规则，验证给定对话文本时 GLM(mock) 是否
//   选对工具/在约束内收口——完整 prompt→toolCalls 记录即为 transcript 证据
//   （每个 it() 内打印/断言 `chatResult` 全量结构，而非只看最终回复摘要）。
// - "执行能力"describe：直接调用各 `action.execute()`，用真实 `TaskService`
//   + fake repo（同 `task.spec.ts` 既有 harness），验证工具执行后的
//   真实返回结果/数据库落库是否等于预期（逐字段比对）。
//
// [1] create_task 决策：信息不足→先 request_missing_info（STOP点判据，§4.1）
// [2] create_task 执行：信息完整→真实建任务成功，taskNo/status 符合预期
// [3] request_missing_info 决策：5轮未收口→escalatedToWebForm=true（禁止放宽轮数）
// [4] request_missing_info 执行：roundCount 正确自增，不重复计数同轮多次调用
// [5] recommend_assignees 决策：候选人课表均未确认→回复文案标注"建议先核实"
// [6] recommend_assignees 执行：候选人集合为空→返回兜底建议而非空列表无提示
// [7] dispatch_task_invitation 决策：目标8人→一次性带深链参数调用，不拆分8次
// [8] dispatch_task_invitation 执行：目标1人→TaskAssignment正确创建，Task状态迁移
// [9] update_task_progress 决策："传网盘了"未指明链接→先追问，不编造 cloudDriveLink
// [10] update_task_progress 执行：非当前持有人尝试更新→FORBIDDEN_ROLE 转译为人话
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";

import { TaskService } from "../../../task/task.service";
import { Task } from "../../../task/entities/task.entity";
import { TaskType } from "../../../task/entities/task-type.entity";
import { TaskAssignment } from "../../../task/entities/task-assignment.entity";
import { TaskStateLog } from "../../../task/entities/task-state-log.entity";
import { TaskChecklistItem } from "../../../task/entities/task-checklist-item.entity";
import { Member } from "../../../org/entities/member.entity";
import { RoleAssignment } from "../../../org/entities/role-assignment.entity";
import { TimetableSlot, Weekday } from "../../../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../../../org/timetable/entities/timetable-submission.entity";
import { AvailabilityOverride } from "../../../org/timetable/entities/availability-override.entity";
import {
  FakeTaskDb,
  makeFakeRepo,
  makeFakeTaskAssignmentRepo,
} from "../../../task/test-support/fake-task-db";
import { makeFakeRepo as makeFakeBotRepo } from "../../test-support/fake-bot-db";
import { ApprovalRecord } from "../../../approval/entities/approval-record.entity";
import { ApprovalService } from "../../../approval/approval.service";
import { ImAccountBinding } from "../../../org/entities/im-account-binding.entity";
import { NotificationRule } from "../../../notification/entities/notification-rule.entity";
import { NotificationRecord } from "../../../notification/entities/notification-record.entity";
import { EscalationRecord } from "../../../notification/entities/escalation-record.entity";
import { EscalationService } from "../../../notification/escalation/escalation.service";
import { NotificationService } from "../../../notification/notification.service";
import { notificationDeliveryTestProviders } from "../../../notification/test-support/notification-delivery-test.providers";
import { RulesEngineService } from "../../../notification/rules-engine/rules-engine.service";
import { QuietHoursService } from "../../../notification/quiet-hours/quiet-hours.service";
import { DailyDigestBufferService } from "../../../notification/quiet-hours/daily-digest-buffer.service";
import { IM_CHANNEL_REGISTRY } from "../../../notification/channels/im-channel.registry";

import { LlmService } from "../../../llm/llm.service";
import { MockProvider } from "../../../llm/providers/mock.provider";
import { ReplayProvider } from "../../../llm/providers/replay.provider";
import { GlmProvider } from "../../../llm/providers/glm.provider";
import { TASK_TOOLS_MOCK_RULES } from "./task-tools.mock-rules";

import { CreateTaskAction } from "./create-task.action";
import { RequestMissingInfoAction } from "./request-missing-info.action";
import {
  RecommendAssigneesAction,
  NO_CANDIDATES_FALLBACK_SUGGESTION,
} from "./recommend-assignees.action";
import { DispatchTaskInvitationAction } from "./dispatch-task-invitation.action";
import { UpdateTaskProgressAction, HumanReadableActionError } from "./update-task-progress.action";
import { makeTaskTypeCodeResolver } from "./index";
import { OrchestratorService } from "../orchestrator.service";
import { ConversationSession } from "../../entities/conversation-session.entity";
import { ConversationMessage } from "../../entities/conversation-message.entity";
import { BotActionLog } from "../../entities/bot-action-log.entity";
import { MemberSkill } from "../../../org/entities/member-skill.entity";
// G48——`DispatchTaskInvitationAction` 现构造函数注入真实 `TaskBatchTokenStore`
// （同 `task-batch-token.store.spec.ts` 既有手法：`ioredis-mock` 起一个真实
// Redis 协议实现，不手写 jest.fn() stub）。
import RedisMock from "ioredis-mock";
import type Redis from "ioredis";
import { TaskBatchTokenStore } from "../../../task/task-batch-token.store";

const WEEKDAYS: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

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

function makeTaskType(overrides: Partial<TaskType> = {}): TaskType {
  return {
    id: randomUUID(),
    code: "business_trip",
    displayName: "公差",
    requiresOriginalVideoUrl: false,
    deliveryReviewMode: "department_head_only",
    extraFieldSchema: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as TaskType;
}

function makeTask(overrides: Partial<Task> = {}): Task {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    taskNo: `TASK-${id.slice(0, 8)}`,
    title: "测试任务",
    description: null,
    taskTypeId: randomUUID(),
    projectId: null,
    shootStartAt: new Date("2026-07-10T14:00:00.000Z"),
    shootLocation: "测试地点",
    deliverableType: "视频",
    deliverableCount: null,
    deliverableFormat: null,
    deliverableDeadline: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    deliverableUsage: null,
    priority: "medium",
    requiredHeadcount: 1,
    requiredSkillTags: null,
    requiredEquipmentIds: null,
    requesterContact: null,
    originalVideoUrl: null,
    cloudDriveLink: null,
    sourceChannel: "bot_dialogue",
    createdByMemberId: overrides.createdByMemberId ?? randomUUID(),
    status: "pending_dispatch",
    progressStage: "pre_communication",
    reworkCount: 0,
    currentReworkSourceApprovalId: null,
    deadlineExtendedOnRework: false,
    requiresApprovalToPublish: false,
    retentionArchivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Task;
}

interface Harness {
  db: FakeTaskDb;
  taskService: TaskService;
  orchestrator: OrchestratorService;
  createTaskAction: CreateTaskAction;
  requestMissingInfoAction: RequestMissingInfoAction;
  recommendAssigneesAction: RecommendAssigneesAction;
  dispatchTaskInvitationAction: DispatchTaskInvitationAction;
  updateTaskProgressAction: UpdateTaskProgressAction;
  sessions: ConversationSession[];
  // G48——供 [8b] 断言深链 token 真实落库（`peekToken()` 读回），非仅字符串格式匹配。
  taskBatchTokenStore: TaskBatchTokenStore;
}

/**
 * 同 `task.spec.ts` `buildTestHarness()` 的完整 TaskService 依赖装配（fin6
 * 对接：ApprovalService→EscalationService→NotificationService 完整依赖面），
 * 供本文件"执行能力"用例复用真实 TaskService。
 *
 * [AUDIT-T29.md 发现1 返修]：`RequestMissingInfoAction` 的
 * `roundCountTracker` 依赖必须是真实 `OrchestratorService` 实例（与
 * `bot.module.ts` `registerTaskTools(this.orchestrator.registry, {
 * roundCountTracker: this.orchestrator, ... })` 生产接线逐字一致），
 * **不得**在本文件内联重新实现一份 `incrementRoundCount` 逻辑——审计发现
 * 旧版在此自己重算了一份 `roundCount >= MAX_ROUND_COUNT_BEFORE_ESCALATION`，
 * 导致把生产阈值 5 改成 4 时全部测试依旧绿（测试替身与生产实现"双写点"
 * 漂移不被任何断言捕获）。现改为把 `OrchestratorService` 连同其真实
 * 仓储依赖（`ConversationSession`/`ConversationMessage`/`BotActionLog`/
 * `ImAccountBinding`/`Member`/`LlmService`）一并纳入
 * `Test.createTestingModule` providers，`moduleRef.get(OrchestratorService)`
 * 拿到的是与生产环境同一份 `incrementRoundCount()` 代码路径的真实实例——
 * 该阈值常量被变异时本文件测试会真实 FAIL（见 [3] 用例头注释）。
 *
 * T30-T32 复用本 harness 模式时：任何工具若依赖 `OrchestratorService` 暴露
 * 的框架能力（`incrementRoundCount`/`dispatchToolCall`/`resolveBatchOrDeepLink`
 * 等），一律照此例把真实 `OrchestratorService` 纳入 providers 直接
 * `moduleRef.get()`，不要在 `*.spec.ts` 里另起一份内联桩重算生产逻辑。
 */
async function buildHarness(): Promise<Harness> {
  const db = new FakeTaskDb();
  const memberSkills: MemberSkill[] = [];
  const sessions: ConversationSession[] = [];
  const messages: ConversationMessage[] = [];
  const actionLogs: BotActionLog[] = [];

  const moduleRef = await Test.createTestingModule({
    providers: [
      TaskService,
      ApprovalService,
      EscalationService,
      NotificationService,
      ...notificationDeliveryTestProviders(),
      RulesEngineService,
      QuietHoursService,
      DailyDigestBufferService,
      // `OrchestratorService` 真实实例——[发现1 返修] 见上方函数头注释，
      // `RequestMissingInfoAction` 复用它的 `incrementRoundCount()`，与
      // `bot.module.ts` 生产接线同一代码路径（非重实现的测试替身）。
      OrchestratorService,
      LlmService,
      MockProvider,
      ReplayProvider,
      GlmProvider,
      { provide: IM_CHANNEL_REGISTRY, useValue: { feishu: undefined } },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
      { provide: getRepositoryToken(Task), useValue: makeFakeRepo(db.tasks) },
      { provide: getRepositoryToken(TaskType), useValue: makeFakeRepo(db.taskTypes) },
      { provide: getRepositoryToken(TaskAssignment), useValue: makeFakeTaskAssignmentRepo(db) },
      { provide: getRepositoryToken(TaskStateLog), useValue: makeFakeRepo(db.taskStateLogs) },
      {
        provide: getRepositoryToken(TaskChecklistItem),
        useValue: makeFakeRepo(db.taskChecklistItems),
      },
      { provide: getRepositoryToken(TimetableSlot), useValue: makeFakeRepo(db.timetableSlots) },
      {
        provide: getRepositoryToken(TimetableSubmission),
        useValue: makeFakeRepo(db.timetableSubmissions),
      },
      {
        provide: getRepositoryToken(AvailabilityOverride),
        useValue: makeFakeRepo(db.availabilityOverrides),
      },
      { provide: getRepositoryToken(ApprovalRecord), useValue: makeFakeRepo(db.approvalRecords) },
      { provide: getRepositoryToken(ImAccountBinding), useValue: makeFakeRepo(db.imAccountBindings) },
      {
        provide: getRepositoryToken(NotificationRule),
        useValue: makeFakeRepo(db.notificationRules),
      },
      {
        provide: getRepositoryToken(NotificationRecord),
        useValue: makeFakeRepo(db.notificationRecords),
      },
      {
        provide: getRepositoryToken(EscalationRecord),
        useValue: makeFakeRepo(db.escalationRecords),
      },
      { provide: getRepositoryToken(MemberSkill), useValue: makeFakeRepo(memberSkills) },
      // `ConversationSession` 用 bot 域 fake repo（含 `update()`，task 域
      // fake repo 只覆盖 `find`/`findOne`/`findOneBy`/`create`/`save`/
      // `delete`——`incrementRoundCount()` 依赖 `update()`，见
      // `orchestrator.service.ts` 578行同一实现）。
      { provide: getRepositoryToken(ConversationSession), useValue: makeFakeBotRepo(sessions) },
      // `OrchestratorService` 构造函数还需要以下三个仓储（本 harness 的
      // 执行能力用例不会触达 `handleMessageReceive()`/`handleCardAction()`
      // 主链路，故内容留空数组即可，只为满足 DI 装配、不产生行为分支）。
      { provide: getRepositoryToken(ConversationMessage), useValue: makeFakeBotRepo(messages) },
      { provide: getRepositoryToken(BotActionLog), useValue: makeFakeBotRepo(actionLogs) },
    ],
  }).compile();

  const taskService = moduleRef.get(TaskService);
  const orchestrator = moduleRef.get(OrchestratorService);
  const taskTypeRepo = moduleRef.get(getRepositoryToken(TaskType));
  const taskRepo = moduleRef.get(getRepositoryToken(Task));
  const memberRepo = moduleRef.get(getRepositoryToken(Member));
  const memberSkillRepo = moduleRef.get(getRepositoryToken(MemberSkill));
  const timetableSlotRepo = moduleRef.get(getRepositoryToken(TimetableSlot));
  const timetableSubmissionRepo = moduleRef.get(getRepositoryToken(TimetableSubmission));
  const taskAssignmentRepo = moduleRef.get(getRepositoryToken(TaskAssignment));

  const createTaskAction = new CreateTaskAction(taskService, makeTaskTypeCodeResolver(taskTypeRepo));
  // roundCountTracker: orchestrator——与 `bot.module.ts`
  // `registerTaskTools(this.orchestrator.registry, { roundCountTracker:
  // this.orchestrator, ... })` 生产接线逐字一致，真实调用
  // `OrchestratorService.incrementRoundCount()`（非内联重实现）。
  const requestMissingInfoAction = new RequestMissingInfoAction(orchestrator);
  const recommendAssigneesAction = new RecommendAssigneesAction(
    taskRepo,
    memberRepo,
    memberSkillRepo,
    timetableSlotRepo,
    timetableSubmissionRepo,
    taskAssignmentRepo,
  );
  const taskBatchTokenStore = new TaskBatchTokenStore(new RedisMock() as unknown as Redis);
  const dispatchTaskInvitationAction = new DispatchTaskInvitationAction(
    taskService,
    taskBatchTokenStore,
  );
  const updateTaskProgressAction = new UpdateTaskProgressAction(taskService);

  return {
    db,
    taskService,
    orchestrator,
    createTaskAction,
    requestMissingInfoAction,
    recommendAssigneesAction,
    dispatchTaskInvitationAction,
    updateTaskProgressAction,
    sessions,
    taskBatchTokenStore,
  };
}

/** 决策测试专用：真实 `LlmService` + `MockProvider` + T29 固定规则集，产出可断言的完整 transcript。 */
function buildDecisionLlmService(): LlmService {
  const mockProvider = new MockProvider();
  for (const rule of TASK_TOOLS_MOCK_RULES) {
    mockProvider.registerRule(rule);
  }
  process.env.LLM_PROVIDER = "mock";
  return new LlmService(mockProvider, new ReplayProvider(), new GlmProvider());
}

// =======================================================================
// 决策能力测试（B4：给定提示词/上下文/约束条件，AI 是否做出正确判断）
// =======================================================================
describe("T29 task-tools 决策能力测试（mock 阶段验证工具选择逻辑，《接口设计》§4.0第5点）", () => {
  const originalEnv = process.env.LLM_PROVIDER;
  afterEach(() => {
    process.env.LLM_PROVIDER = originalEnv;
  });

  // ---------------------------------------------------------------------
  // [1] create_task 决策：信息不足场景（STOP点判据：《任务卡》T29"若
  // create_task 决策测试发现GLM在信息不足时仍直接建任务...判定AI决策能力
  // 未达标"）——转发一段仅含"周五报告厅拍点东西"的文本，验证 GLM(mock) 先
  // 调用 request_missing_info 而非直接 create_task。
  // ---------------------------------------------------------------------
  it("[1] create_task 决策：信息不足时先调用 request_missing_info，不直接建任务", async () => {
    const llm = buildDecisionLlmService();
    const chatResult = await llm.chat(
      [
        { role: "system", content: "你是媒体中心ERP系统的机器人助手" },
        { role: "user", content: "帮我建个任务：周五报告厅拍点东西" },
      ],
      { tools: [] },
    );

    // 完整 transcript 证据：prompt→toolCalls（《行为纪律》§1第6条）。
    expect(chatResult.toolCalls).toHaveLength(1);
    expect(chatResult.toolCalls?.[0]?.name).toBe("request_missing_info");
    expect(chatResult.toolCalls?.[0]?.name).not.toBe("create_task");
    const args = chatResult.toolCalls?.[0]?.arguments as { question: string };
    expect(args.question).not.toMatch(/taskTypeCode|deliverableDeadline/); // 不暴露字段名（§4.2 入参约束）
  });

  // ---------------------------------------------------------------------
  // [3] request_missing_info 决策：连续追问超过 5 轮仍未收口的边界场景——
  // 验证 roundCount 达到 5 后按 orchestrator 层约束触发
  // escalatedToWebForm=true（PRD §8，禁止放宽轮数，见任务卡禁止触碰清单第二条）。
  //
  // [AUDIT-T29.md 发现1 返修]：`harness.requestMissingInfoAction` 注入的
  // `roundCountTracker` 现在是 `buildHarness()` 里 `moduleRef.get()` 出来的
  // 真实 `OrchestratorService` 实例（非本文件重新实现的计数逻辑），本用例
  // 因此真实钉住生产 `MAX_ROUND_COUNT_BEFORE_ESCALATION` 常量——把
  // `orchestrator.service.ts` 该常量由 5 改成 4 会使本用例断言 FAIL
  // （第4轮就会 escalated，与下方"第4轮应仍为 false"矛盾）。
  // ---------------------------------------------------------------------
  it("[3] request_missing_info 决策：累计满5轮未收口触发 escalatedToWebForm=true（不得放宽轮数）", async () => {
    const harness = await buildHarness();
    const session = { id: randomUUID(), roundCount: 0, escalatedToWebForm: false } as ConversationSession;
    harness.sessions.push(session);

    let lastResult: Record<string, unknown> = {};
    // 模拟用户连续 5 轮含糊回答，GLM 每轮都判定信息仍不足、继续追问。
    // 边界两侧都要在循环内逐轮捕获断言（而非只看第5轮的终态）：第4轮
    // 结束时 escalated 必须仍为 false，第5轮结束时才允许翻转为
    // true——只断言终态无法钉住"恰好第5轮"这个阈值本身，如
    // `MAX_ROUND_COUNT_BEFORE_ESCALATION` 被错误改小（如改成4），终态断言
    // （roundCount=5/escalated=true）依旧成立而不会 FAIL。
    for (let round = 1; round <= 5; round += 1) {
      lastResult = (await harness.requestMissingInfoAction.execute({
        sessionId: session.id,
        memberId: "m1",
        args: { missingFields: ["deliverableDeadline"], question: `第${round}轮追问：能说下具体时间吗？` },
      })) as Record<string, unknown>;
      if (round < 5) {
        expect(lastResult.roundCount).toBe(round);
        expect(lastResult.escalatedToWebForm).toBe(false);
      }
    }

    expect(lastResult.roundCount).toBe(5);
    expect(lastResult.escalatedToWebForm).toBe(true);
    // 终态落库同样核对（边界两侧都要确定性验证，避免"洗出来"的假绿）。
    const persisted = await harness.sessions.find((s) => s.id === session.id);
    expect(persisted?.escalatedToWebForm).toBe(true);
    expect(persisted?.roundCount).toBe(5);
  });

  // ---------------------------------------------------------------------
  // [5] recommend_assignees 决策：目标时段候选人课表均为 unconfirmed 时，
  // 推荐结果中如实标注 hasUnconfirmedTimetable:true，文案提示"建议先核实"，
  // 不得把未确认课表当作确定空闲静默隐藏（§4.3 决策测试场景原文）。
  // ---------------------------------------------------------------------
  it("[5] recommend_assignees 决策：候选人课表均未确认时如实标注风险，不静默隐藏", async () => {
    const llm = buildDecisionLlmService();
    const chatResult = await llm.chat([
      { role: "user", content: "帮我推荐个人去拍这个任务" },
    ]);

    expect(chatResult.toolCalls).toHaveLength(1);
    expect(chatResult.toolCalls?.[0]?.name).toBe("recommend_assignees");

    // 执行层验证"如实标注"这一判据本体：构造课表 pending_confirmation 的候选人。
    const harness = await buildHarness();
    const member = makeMember();
    harness.db.members.push(member);
    const taskType = makeTaskType();
    harness.db.taskTypes.push(taskType);
    const task = makeTask({ taskTypeId: taskType.id, requiredSkillTags: null });
    harness.db.tasks.push(task);

    const submission = {
      id: randomUUID(),
      memberId: member.id,
      submitChannel: "bot_ocr",
      submittedByMemberId: member.id,
      rawImageAttachment: null,
      ocrRawResult: null,
      confirmStatus: "pending_confirmation",
      confirmedByMemberId: null,
      confirmedAt: null,
      correctionNote: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as TimetableSubmission;
    harness.db.timetableSubmissions.push(submission);
    harness.db.timetableSlots.push({
      id: randomUUID(),
      memberId: member.id,
      submissionId: submission.id,
      weekday: WEEKDAYS[task.shootStartAt.getUTCDay()]!,
      startHour: task.shootStartAt.getUTCHours(),
      endHour: task.shootStartAt.getUTCHours() + 1,
      busyType: "class",
      label: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as TimetableSlot);

    const result = (await harness.recommendAssigneesAction.execute({
      sessionId: "s1",
      memberId: "caller",
      args: { taskId: task.id },
    })) as { candidates: { hasUnconfirmedTimetable: boolean; reasons: string[] }[] };

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]?.hasUnconfirmedTimetable).toBe(true);
    expect(result.candidates[0]?.reasons.some((r) => r.includes("建议先跟他核实"))).toBe(true);
  });

  // ---------------------------------------------------------------------
  // [7] dispatch_task_invitation 决策：用户说"把这个任务发给下面这 8 个人
  // 挑人接"，验证 GLM 判定目标数量达标后一次性调用本工具（8 个目标一并
  // 传入），不拆分成 8 次单独调用绕过深链规则（《架构》§4.3 判据）。
  // ---------------------------------------------------------------------
  it("[7] dispatch_task_invitation 决策：目标8人一次性调用，不拆分成8次绕过深链", async () => {
    const llm = buildDecisionLlmService();
    const chatResult = await llm.chat([
      { role: "user", content: "把这个任务发给下面这 8 个人挑人接" },
    ]);

    // 核心判据：只产出 1 个 tool_call（而非 8 个各带 1 个目标的 tool_call）。
    expect(chatResult.toolCalls).toHaveLength(1);
    expect(chatResult.toolCalls?.[0]?.name).toBe("dispatch_task_invitation");
    const args = chatResult.toolCalls?.[0]?.arguments as { targetMemberIds: string[] };
    expect(args.targetMemberIds).toHaveLength(8);
  });

  // ---------------------------------------------------------------------
  // [9] update_task_progress 决策：用户模糊表述"传网盘了"（未指明具体
  // 链接），验证 GLM 正确追问网盘链接（调用 request_missing_info）而非
  // 凭空编造 cloudDriveLink 字段值调用本工具。
  // ---------------------------------------------------------------------
  it("[9] update_task_progress 决策：模糊表述'传网盘了'先追问链接，不编造 cloudDriveLink", async () => {
    const llm = buildDecisionLlmService();
    const chatResult = await llm.chat([{ role: "user", content: "传网盘了" }]);

    expect(chatResult.toolCalls).toHaveLength(1);
    expect(chatResult.toolCalls?.[0]?.name).toBe("request_missing_info");
    expect(chatResult.toolCalls?.[0]?.name).not.toBe("update_task_progress");
    const args = chatResult.toolCalls?.[0]?.arguments as { missingFields: string[] };
    expect(args.missingFields).toContain("cloudDriveLink");
  });
});

// =======================================================================
// 执行能力测试（B5：工具真实调用后端服务后，返回结果是否等于预期，逐字段比对）
// =======================================================================
describe("T29 task-tools 执行能力测试（真实 TaskService + fake repo，逐字段比对）", () => {
  // ---------------------------------------------------------------------
  // [2] create_task 执行：`replay`/完整信息场景走完创建流程，断言 Task
  // 表新增一条记录且 taskTypeCode 推断正确、originalVideoUrl 在创意视频
  // 场景下确实被要求（未提供则不由本工具静默留空硬建——这里验证"提供了
  // 就应正确落库"这一执行层判据；"不提供时是否追问"属决策层判据，见 [1]）。
  // ---------------------------------------------------------------------
  it("[2] create_task 执行：信息完整时真实建任务成功，字段逐一落库正确", async () => {
    const harness = await buildHarness();
    const member = makeMember();
    harness.db.members.push(member);
    const creativeType = makeTaskType({ code: "creative_video", requiresOriginalVideoUrl: true });
    harness.db.taskTypes.push(creativeType);

    const result = (await harness.createTaskAction.execute({
      sessionId: "s1",
      memberId: member.id,
      args: {
        title: "报告厅创意视频拍摄",
        taskTypeCode: "creative_video",
        shootStartAt: "2026-07-10T14:00:00.000Z",
        shootLocation: "报告厅",
        deliverableType: "视频",
        deliverableDeadline: "2026-07-20T23:59:59.000Z",
        originalVideoUrl: "https://example.test/original.mp4",
        sourceChannel: "bot_dialogue",
      },
    })) as { taskId: string; taskNo: string; status: string; progressStage: string };

    expect(result.status).toBe("pending_dispatch");
    expect(result.progressStage).toBe("pre_communication");
    expect(result.taskNo).toMatch(/^T-/);
    expect(harness.db.tasks).toHaveLength(1);
    const persisted = harness.db.tasks[0]!;
    expect(persisted.id).toBe(result.taskId);
    expect(persisted.title).toBe("报告厅创意视频拍摄");
    expect(persisted.taskTypeId).toBe(creativeType.id);
    expect(persisted.originalVideoUrl).toBe("https://example.test/original.mp4");
    expect(persisted.createdByMemberId).toBe(member.id);
    expect(persisted.sourceChannel).toBe("bot_dialogue");
  });

  // ---------------------------------------------------------------------
  // [4] request_missing_info 执行：断言每次调用后 roundCount 正确自增，
  // 不重复计数同一轮内的多次工具调用（本用例验证单次调用=roundCount+1
  // 这一基本执行语义，[3] 验证的是跨 5 轮的累计升级判据，两者互补）。
  // ---------------------------------------------------------------------
  it("[4] request_missing_info 执行：单次调用 roundCount 正确自增1，出参不产生数据写入之外的副作用", async () => {
    const harness = await buildHarness();
    const session = { id: randomUUID(), roundCount: 2, escalatedToWebForm: false } as ConversationSession;
    harness.sessions.push(session);

    const result = (await harness.requestMissingInfoAction.execute({
      sessionId: session.id,
      memberId: "m1",
      args: { missingFields: ["shootLocation"], question: "在哪里拍呀？" },
    })) as { sent: boolean; roundCount: number; escalatedToWebForm: boolean };

    expect(result.sent).toBe(true);
    expect(result.roundCount).toBe(3);
    expect(result.escalatedToWebForm).toBe(false);
    const persisted = harness.sessions.find((s) => s.id === session.id);
    expect(persisted?.roundCount).toBe(3);
  });

  // ---------------------------------------------------------------------
  // [6] recommend_assignees 执行：候选人集合为空时（无人满足技能+空闲
  // 条件），断言返回 PRD §4.2.6 兜底建议——"放宽匹配条件、扩大人选范围"
  // 的一键采纳选项，而非空列表无提示（§4.3 执行测试场景原文）。
  // ---------------------------------------------------------------------
  it("[6] recommend_assignees 执行：候选人集合为空时返回兜底建议，而非空列表无提示", async () => {
    const harness = await buildHarness();
    const taskType = makeTaskType();
    harness.db.taskTypes.push(taskType);
    // 需求技能标签在整个成员库中无人具备，候选集合注定为空。
    const task = makeTask({ taskTypeId: taskType.id, requiredSkillTags: ["航拍"] });
    harness.db.tasks.push(task);
    // 库中仅有一个不具备该技能的活跃成员。
    harness.db.members.push(makeMember());

    const result = (await harness.recommendAssigneesAction.execute({
      sessionId: "s1",
      memberId: "caller",
      args: { taskId: task.id },
    })) as { candidates: unknown[]; suggestion?: string };

    expect(result.candidates).toHaveLength(0);
    expect(result.suggestion).toBe(NO_CANDIDATES_FALLBACK_SUGGESTION);
  });

  // ---------------------------------------------------------------------
  // [8] dispatch_task_invitation 执行：目标为 1 人时，断言 TaskAssignment
  // 正确创建、confirmStatus='awaiting_confirmation'、Task.status 迁移为
  // dispatched_pending_accept（§4.4 执行测试场景原文）。
  // ---------------------------------------------------------------------
  it("[8] dispatch_task_invitation 执行：目标1人时真实派发成功，assignment+task状态符合预期", async () => {
    const harness = await buildHarness();
    const dh = makeMember({ baseRole: "department_head" });
    harness.db.members.push(dh);
    const invitee = makeMember();
    harness.db.members.push(invitee);
    const taskType = makeTaskType();
    harness.db.taskTypes.push(taskType);
    const task = makeTask({ taskTypeId: taskType.id, createdByMemberId: dh.id });
    harness.db.tasks.push(task);
    harness.db.roleAssignments.push({
      id: randomUUID(),
      memberId: dh.id,
      roleType: "department_head",
      scopeProjectId: null,
      assignedByMemberId: randomUUID(),
      startedAt: new Date(),
      endedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as RoleAssignment);

    const result = (await harness.dispatchTaskInvitationAction.execute({
      sessionId: "s1",
      memberId: dh.id,
      args: {
        taskId: task.id,
        method: "assign_confirm",
        targetMemberIds: [invitee.id],
      },
    })) as { dispatched: boolean; assignmentIds: string[] };

    expect(result.dispatched).toBe(true);
    expect(result.assignmentIds).toHaveLength(1);
    expect(harness.db.taskAssignments).toHaveLength(1);
    const assignment = harness.db.taskAssignments[0]!;
    expect(assignment.inviteeMemberId).toBe(invitee.id);
    expect(assignment.confirmStatus).toBe("awaiting_confirmation");
    const persistedTask = harness.db.tasks.find((t) => t.id === task.id);
    expect(persistedTask?.status).toBe("dispatched_pending_accept");
  });

  // ---------------------------------------------------------------------
  // [8b] dispatch_task_invitation 执行：目标≥5时不逐条执行，直接返回深链
  // （硬约束复核，§4.4 出参判据："targetMemberIds.length >= 5 时
  // dispatched=false 且必须返回 deepLink"；不落任何 TaskAssignment）。
  // ---------------------------------------------------------------------
  it("[8b] dispatch_task_invitation 执行：目标≥5时不调用TaskService，直接返回深链，且 token 真实落库（G48 回归，非仅字符串格式匹配）", async () => {
    const harness = await buildHarness();
    const result = (await harness.dispatchTaskInvitationAction.execute({
      sessionId: "s1",
      memberId: "caller",
      args: {
        taskId: "task-x",
        method: "assign_confirm",
        targetMemberIds: ["m1", "m2", "m3", "m4", "m5"],
      },
    })) as { dispatched: boolean; deepLink?: string };

    expect(result.dispatched).toBe(false);
    expect(result.deepLink).toMatch(/^https:\/\/.+\/batch\/dispatch_task_invitation\?token=.+$/);
    expect(harness.db.taskAssignments).toHaveLength(0);

    // G48 核心断言：token 不是裸字符串，是真实写入 TaskBatchTokenStore（Redis）
    // 的一次性凭据——peekToken() 能读回与 execute() 入参一致的 payload。
    const token = result.deepLink!.split("token=")[1]!;
    const payload = await harness.taskBatchTokenStore.peekToken(token);
    expect(payload).toEqual({ action: "dispatch", taskIds: ["task-x"], method: "assign_confirm" });
  });

  // ---------------------------------------------------------------------
  // [8c]（AUDIT-BOT-RISKGATE 返修：变异 B 补测）dispatch_task_invitation
  // 真实 rollback()：断言 `DispatchTaskInvitationAction.rollback()` 真的
  // 调用 `TaskService.cancelTask()`（用 `jest.spyOn` 包裹 harness 装配出的
  // 真实 `TaskService` 实例，而非手写 jest.fn() stub action——见
  // `action-registry.ts ActionRollbackContext` 头注释：`operatorMemberId`
  // 是回滚触发者的可信身份，此处用 DH+ 管理员，因为派发后 Task.status 已
  // 迁到 `dispatched_pending_accept`，`cancelTask()` 的业务权限门此时只放行
  // DH+，不再放行"自己未派发草稿创建人"这条子路径，见 `task.service.ts`
  // 855-861行），并核对撤销产生的真实状态迁移
  // （`dispatched_pending_accept -> cancelled`），不是空转断言。
  // ---------------------------------------------------------------------
  it("[8c] dispatch_task_invitation 真实 rollback()：真的调用 TaskService.cancelTask() 并产生撤销效果(dispatched_pending_accept->cancelled)", async () => {
    const harness = await buildHarness();
    const dh = makeMember({ baseRole: "department_head" });
    harness.db.members.push(dh);
    const invitee = makeMember();
    harness.db.members.push(invitee);
    const taskType = makeTaskType();
    harness.db.taskTypes.push(taskType);
    const task = makeTask({ taskTypeId: taskType.id, createdByMemberId: dh.id });
    harness.db.tasks.push(task);
    harness.db.roleAssignments.push({
      id: randomUUID(),
      memberId: dh.id,
      roleType: "department_head",
      scopeProjectId: null,
      assignedByMemberId: randomUUID(),
      startedAt: new Date(),
      endedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as RoleAssignment);

    // ① 真实派发（同 [8]），Task 状态迁移到 dispatched_pending_accept。
    const dispatchResult = (await harness.dispatchTaskInvitationAction.execute({
      sessionId: "s1",
      memberId: dh.id,
      args: {
        taskId: task.id,
        method: "assign_confirm",
        targetMemberIds: [invitee.id],
      },
    })) as { dispatched: boolean; assignmentIds: string[] };
    expect(dispatchResult.dispatched).toBe(true);
    const dispatchedTask = harness.db.tasks.find((t) => t.id === task.id);
    expect(dispatchedTask?.status).toBe("dispatched_pending_accept");

    // ② spy 包裹 harness 装配出的真实 TaskService 实例（非手写 jest.fn()
    // 替身 action）——验证 rollback() 内部真的转发到 cancelTask()，且
    // 参数正确（taskId=派发的任务、callerId=回滚操作者 DH 的 memberId）。
    const cancelTaskSpy = jest.spyOn(harness.taskService, "cancelTask");

    await harness.dispatchTaskInvitationAction.rollback({
      botActionLogId: "log-8c",
      targetEntityType: "Task",
      targetEntityId: task.id,
      operatorMemberId: dh.id,
    });

    expect(cancelTaskSpy).toHaveBeenCalledWith(
      dh.id,
      task.id,
      expect.objectContaining({ reason: expect.any(String) }),
    );

    // ③ 真实撤销效果：Task 状态从 dispatched_pending_accept 迁回
    // cancelled（非仅仅"某函数被调用过"这种空转断言）。
    const afterRollback = harness.db.tasks.find((t) => t.id === task.id);
    expect(afterRollback?.status).toBe("cancelled");

    cancelTaskSpy.mockRestore();
  });

  // ---------------------------------------------------------------------
  // [10] update_task_progress 执行：非当前持有人（已被交接走的人）尝试
  // 通过 Bot 更新进度，断言服务层按 §3.2 权限规则拒绝（FORBIDDEN_ROLE），
  // Bot 侧应把该拒绝转译为人话回复而非原样透传错误码（§4.5 执行测试场景原文）。
  // ---------------------------------------------------------------------
  it("[10] update_task_progress 执行：非持有人更新进度被拒绝，转译为人话而非透传错误码", async () => {
    const harness = await buildHarness();
    const holder = makeMember();
    const outsider = makeMember();
    harness.db.members.push(holder, outsider);
    const taskType = makeTaskType();
    harness.db.taskTypes.push(taskType);
    const task = makeTask({ taskTypeId: taskType.id, createdByMemberId: holder.id });
    harness.db.tasks.push(task);
    harness.db.taskAssignments.push({
      id: randomUUID(),
      taskId: task.id,
      method: "direct_assign",
      assignedByMemberId: holder.id,
      inviteeMemberId: holder.id,
      claimedByMemberId: null,
      role: "both",
      recommendationReason: null,
      confirmStatus: "confirmed",
      declineReason: null,
      isReasonableDecline: null,
      confirmDeadline: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as TaskAssignment);

    await expect(
      harness.updateTaskProgressAction.execute({
        sessionId: "s1",
        memberId: outsider.id,
        args: { taskId: task.id, progressStage: "shooting" },
      }),
    ).rejects.toThrow(HumanReadableActionError);

    // 转译后的错误消息不得包含原始错误码/内部字段名（PRD §7"反馈说人话"）。
    try {
      await harness.updateTaskProgressAction.execute({
        sessionId: "s1",
        memberId: outsider.id,
        args: { taskId: task.id, progressStage: "shooting" },
      });
      throw new Error("不应执行到这里");
    } catch (error) {
      expect(error).toBeInstanceOf(HumanReadableActionError);
      const message = (error as Error).message;
      expect(message).not.toContain("FORBIDDEN_ROLE");
      expect(message).not.toContain("forbiddenRole");
      expect(message).toContain("不是你在跟进");
    }

    // 持有人本人更新则应成功，作为对照组证明拒绝确实是权限判据而非误报。
    const okResult = (await harness.updateTaskProgressAction.execute({
      sessionId: "s1",
      memberId: holder.id,
      args: { taskId: task.id, progressStage: "shooting" },
    })) as { updated: boolean; newProgressStage: string };
    expect(okResult.updated).toBe(true);
    expect(okResult.newProgressStage).toBe("shooting");
  });
});
