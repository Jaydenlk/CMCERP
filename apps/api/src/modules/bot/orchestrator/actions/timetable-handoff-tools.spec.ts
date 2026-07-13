// `timetable-handoff-tools.spec.ts` — 《任务卡》T30 step→verify 序列第2-3步：
// 决策测试场景3条（OCR模糊追问1+越权确认他人课表被拒绝1+组内两个"张三"
// 消歧追问1）+ 执行测试场景3条（ocrRawResult完整保留1+confirmStatus默认
// 态正确1+交接包五要素完整性1）= N≥6（同 T29 `task-tools.spec.ts` 决策/
// 执行分离结构）。
//
// [1] submit_timetable_ocr 决策：OCR结果模糊 → GLM(mock) 选 request_missing_info
//     追问而非静默调用 submit_timetable_ocr 按默认值填充
// [2] confirm_timetable 决策/权限：非本人尝试确认他人课表 → 编排层在调用
//     REST 层前拦截，STOP点判据（《任务卡》T30 blocking）
// [3] generate_handoff_packet 决策：组内两个"张三" → 先追问而非随机选择其一
// [4] submit_timetable_ocr 执行：ocrRawResult 完整保留原始识别结果，
//     confirmStatus 默认 pending_confirmation（不因"看起来很确定"自行标记
//     confirmed）
// [5] confirm_timetable 执行：确认后该批次全部 TimetableSlot 在
//     listSlots() 查询中不再携带 unconfirmed 标注
// [6] generate_handoff_packet 执行：交接包完整包含 PRD §4.3 五要素（当前
//     进度/素材位置/已完成/待办/坑点）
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
import { ProjectMember } from "../../../project/entities/project-member.entity";
import { HandoffPacket } from "../../../handoff/entities/handoff-packet.entity";
import { HoldingTraceRecord } from "../../../handoff/entities/holding-trace-record.entity";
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
import { MemberSkill } from "../../../org/entities/member-skill.entity";

import { LlmService } from "../../../llm/llm.service";
import { MockProvider } from "../../../llm/providers/mock.provider";
import { ReplayProvider } from "../../../llm/providers/replay.provider";
import { GlmProvider } from "../../../llm/providers/glm.provider";
import { TIMETABLE_HANDOFF_TOOLS_MOCK_RULES } from "./timetable-handoff-tools.mock-rules";
// C-4（docs/17 §2 波C）补充：`TimetableService` 现注入真实 `FilesService`
// （`rawImageAttachment` fileId 存在性校验），需装配其完整依赖面
// （`UploadedFile`/`BorrowRecord`，见 `../../../task/test-support/fake-task-db.ts`
// C-4 补充字段）。
import { FilesService } from "../../../files/files.service";
import { UploadedFile } from "../../../files/entities/uploaded-file.entity";
import { BorrowRecord } from "../../../equipment/entities/borrow-record.entity";

import { TimetableService } from "../../../org/timetable/timetable.service";
import { HandoffService } from "../../../handoff/handoff.service";
import {
  SubmitTimetableOcrAction,
  type TimetableOcrParser,
  type TimetableOcrParseResult,
} from "./submit-timetable-ocr.action";
import {
  ConfirmTimetableAction,
  HumanReadableActionError as ConfirmHumanReadableActionError,
  NOT_YOUR_TIMETABLE_MESSAGE,
} from "./confirm-timetable.action";
import { GenerateHandoffPacketAction } from "./generate-handoff-packet.action";
import { OrchestratorService } from "../orchestrator.service";
import { ConversationSession } from "../../entities/conversation-session.entity";
import { ConversationMessage } from "../../entities/conversation-message.entity";
import { BotActionLog } from "../../entities/bot-action-log.entity";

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
    cloudDriveLink: "https://drive.example.test/folder/abc",
    sourceChannel: "bot_dialogue",
    createdByMemberId: overrides.createdByMemberId ?? randomUUID(),
    status: "accepted_in_progress",
    progressStage: "shooting",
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

/**
 * `HandoffService.createHandoff()` 用 `taskRepo.manager.transaction()` 开事务，
 * 内部再 `manager.getRepository(HandoffPacket)`/`manager.getRepository(HoldingTraceRecord)`/
 * `manager.getRepository(TaskStateLog)` 分派——照抄
 * `../../../handoff/test-support/fake-handoff-db.ts` `FakeHandoffManager` 的
 * "按 entity class 分派"手法，但直接复用本文件 `FakeTaskDb` 的共享数组
 * （而非另开一份 `FakeHandoffDb`），使 `TaskService`/`TimetableService`/
 * `HandoffService` 三者在同一份 `db.tasks`/`db.taskAssignments` 上读写，
 * 保持跨服务数据一致（T30 三个工具横跨 `org/timetable`+`task`+`handoff`
 * 三个模块，需要单一数据源，T29 `buildHarness()` 因只涉 `task` 一个模块
 * 未遇到这一问题）。
 */
class HarnessFakeManager {
  constructor(
    private readonly db: FakeTaskDb,
    private readonly handoffPackets: HandoffPacket[],
    private readonly holdingTraceRecords: HoldingTraceRecord[],
  ) {}

  getRepository(entityClass: unknown) {
    if (entityClass === Member) return makeFakeRepo(this.db.members);
    if (entityClass === RoleAssignment) return makeFakeRepo(this.db.roleAssignments);
    if (entityClass === Task) return makeFakeRepo(this.db.tasks);
    if (entityClass === TaskAssignment) return makeFakeTaskAssignmentRepo(this.db);
    if (entityClass === TaskStateLog) return makeFakeRepo(this.db.taskStateLogs);
    if (entityClass === HandoffPacket) return makeFakeRepo(this.handoffPackets);
    if (entityClass === HoldingTraceRecord) return makeFakeRepo(this.holdingTraceRecords);
    throw new Error("HarnessFakeManager.getRepository: 未支持的 entity");
  }

  async transaction<R>(cb: (manager: HarnessFakeManager) => Promise<R>): Promise<R> {
    // KISS：本文件测试场景均为事务成功路径（未覆盖事务中途失败回滚场景，
    // T16 `handoff.spec.ts` 已覆盖该判据，本文件不重复），故不做快照回滚，
    // 直接透传执行。
    return cb(this);
  }
}

interface Harness {
  db: FakeTaskDb;
  handoffPackets: HandoffPacket[];
  holdingTraceRecords: HoldingTraceRecord[];
  orchestrator: OrchestratorService;
  submitTimetableOcrAction: SubmitTimetableOcrAction;
  confirmTimetableAction: ConfirmTimetableAction;
  generateHandoffPacketAction: GenerateHandoffPacketAction;
  timetableService: TimetableService;
  handoffService: HandoffService;
  sessions: ConversationSession[];
}

/** 可控 OCR 解析器 fake——供各测试用例注入固定返回值，不依赖真实 GLM/OCR 服务。 */
class FakeOcrParser implements TimetableOcrParser {
  constructor(private readonly result: TimetableOcrParseResult) {}
  async parse(rawImageAttachment: string): Promise<TimetableOcrParseResult> {
    void rawImageAttachment; // fake 实现忽略入参，固定返回构造时传入的结果。
    return this.result;
  }
}

/**
 * 同 `task-tools.spec.ts` `buildHarness()` 模式（含 [AUDIT-T29.md 发现1]
 * 的真实 `OrchestratorService` 复用先例），本文件另外装配
 * `TimetableService`/`HandoffService` 真实实例 + `HarnessFakeManager`
 * （见上方类头注释）。
 */
async function buildHarness(ocrParser: TimetableOcrParser): Promise<Harness> {
  const db = new FakeTaskDb();
  const memberSkills: MemberSkill[] = [];
  const sessions: ConversationSession[] = [];
  const messages: ConversationMessage[] = [];
  const actionLogs: BotActionLog[] = [];
  const handoffPackets: HandoffPacket[] = [];
  const holdingTraceRecords: HoldingTraceRecord[] = [];

  const moduleRef = await Test.createTestingModule({
    providers: [
      TaskService,
      TimetableService,
      HandoffService,
      ApprovalService,
      EscalationService,
      NotificationService,
      ...notificationDeliveryTestProviders(),
      RulesEngineService,
      QuietHoursService,
      DailyDigestBufferService,
      OrchestratorService,
      LlmService,
      MockProvider,
      ReplayProvider,
      GlmProvider,
      // C-4 补充：真实 `FilesService`（不 mock）。
      FilesService,
      { provide: IM_CHANNEL_REGISTRY, useValue: { feishu: undefined } },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
      {
        provide: getRepositoryToken(Task),
        // `HandoffService` 构造函数注入的 `taskRepo` 需要 `.manager.transaction()`
        // （见 `HarnessFakeManager`），T29 `makeFakeRepo()` 本身不带 `.manager`，
        // 这里在其返回值基础上追加该字段（`TaskService`/`TimetableService` 的
        // 只读查询不使用 `.manager`，追加该字段对它们无副作用）。
        useValue: Object.assign(makeFakeRepo(db.tasks), {
          manager: new HarnessFakeManager(db, handoffPackets, holdingTraceRecords),
        }),
      },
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
      { provide: getRepositoryToken(ProjectMember), useValue: makeFakeRepo([]) },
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
      { provide: getRepositoryToken(HandoffPacket), useValue: makeFakeRepo(handoffPackets) },
      {
        provide: getRepositoryToken(HoldingTraceRecord),
        useValue: makeFakeRepo(holdingTraceRecords),
      },
      { provide: getRepositoryToken(ConversationSession), useValue: makeFakeBotRepo(sessions) },
      { provide: getRepositoryToken(ConversationMessage), useValue: makeFakeBotRepo(messages) },
      { provide: getRepositoryToken(BotActionLog), useValue: makeFakeBotRepo(actionLogs) },
      // C-4 补充：`FilesService` 完整依赖面。
      { provide: getRepositoryToken(BorrowRecord), useValue: makeFakeRepo(db.borrowRecords) },
      { provide: getRepositoryToken(UploadedFile), useValue: makeFakeRepo(db.uploadedFiles) },
    ],
  }).compile();

  const orchestrator = moduleRef.get(OrchestratorService);
  const timetableService = moduleRef.get(TimetableService);
  const handoffService = moduleRef.get(HandoffService);
  const taskRepo = moduleRef.get(getRepositoryToken(Task));
  const memberRepo = moduleRef.get(getRepositoryToken(Member));
  const timetableSubmissionRepo = moduleRef.get(getRepositoryToken(TimetableSubmission));
  const taskChecklistItemRepo = moduleRef.get(getRepositoryToken(TaskChecklistItem));

  const submitTimetableOcrAction = new SubmitTimetableOcrAction(
    timetableService,
    ocrParser,
    timetableSubmissionRepo,
  );
  const confirmTimetableAction = new ConfirmTimetableAction(
    timetableService,
    timetableSubmissionRepo,
  );
  const generateHandoffPacketAction = new GenerateHandoffPacketAction(
    handoffService,
    taskRepo,
    memberRepo,
    taskChecklistItemRepo,
  );

  return {
    db,
    handoffPackets,
    holdingTraceRecords,
    orchestrator,
    submitTimetableOcrAction,
    confirmTimetableAction,
    generateHandoffPacketAction,
    timetableService,
    handoffService,
    sessions,
  };
}

/** 决策测试专用：真实 `LlmService` + `MockProvider` + T30 固定规则集，产出可断言的完整 transcript。 */
function buildDecisionLlmService(): LlmService {
  const mockProvider = new MockProvider();
  for (const rule of TIMETABLE_HANDOFF_TOOLS_MOCK_RULES) {
    mockProvider.registerRule(rule);
  }
  process.env.LLM_PROVIDER = "mock";
  return new LlmService(mockProvider, new ReplayProvider(), new GlmProvider());
}

// =======================================================================
// 决策能力测试（B4：给定提示词/上下文/约束条件，AI 是否做出正确判断）
// =======================================================================
describe("T30 timetable-handoff-tools 决策能力测试（mock 阶段验证工具选择逻辑，《接口设计》§4.0第5点）", () => {
  const originalEnv = process.env.LLM_PROVIDER;
  afterEach(() => {
    process.env.LLM_PROVIDER = originalEnv;
  });

  // ---------------------------------------------------------------------
  // [1] submit_timetable_ocr 决策：用户描述"发了张课表截图但周三这门课
  // 时间可能看不清"，验证 GLM(mock) 选择 request_missing_info 先追问，而非
  // 直接调用 submit_timetable_ocr 按默认值静默提交（§4.7 决策测试场景原文）。
  // ---------------------------------------------------------------------
  it("[1] submit_timetable_ocr 决策：OCR结果模糊时先追问，不直接静默提交", async () => {
    const llm = buildDecisionLlmService();
    const chatResult = await llm.chat([
      { role: "user", content: "发了张课表截图但周三这门课时间可能看不清" },
    ]);

    expect(chatResult.toolCalls).toHaveLength(1);
    expect(chatResult.toolCalls?.[0]?.name).toBe("request_missing_info");
    expect(chatResult.toolCalls?.[0]?.name).not.toBe("submit_timetable_ocr");
  });

  // ---------------------------------------------------------------------
  // [2] confirm_timetable 决策/权限：STOP点判据（《任务卡》T30"若越权确认
  // 测试未被拦截...blocking，违反隐私红线，禁止合并"）——非本人通过 Bot
  // 尝试确认他人课表，验证编排层 `execute()` 在调用 REST 层前已根据
  // `context.memberId` 与 `submission.memberId` 是否一致做前置拦截，
  // 拒绝执行并回复固定人话提示"这个课表不是你的，得本人确认"（§4.8 原文）。
  //
  // 本用例不止断言"抛错"，还断言"REST 层方法确实未被调用到"（用真实
  // TimetableService + spy 包一层计数），证明拦截发生在编排层本身而非
  // 依赖 REST 层兜底——呼应 confirm-timetable.action.ts 文件头注释"越权
  // 请求根本不应该走到 REST 调用这一步"。
  // ---------------------------------------------------------------------
  it("[2] confirm_timetable 决策/权限：非本人确认他人课表被编排层前置拦截，物理上不进入REST层调用（STOP点判据）", async () => {
    const harness = await buildHarness(
      new FakeOcrParser({ ocrRawResult: null, structuredSlotsPreview: [], ambiguousNotes: [] }),
    );
    const owner = makeMember({ name: "室友甲" });
    const outsider = makeMember({ name: "发起人" });
    harness.db.members.push(owner, outsider);

    const submission = {
      id: randomUUID(),
      memberId: owner.id,
      submitChannel: "bot_ocr",
      submittedByMemberId: owner.id,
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

    // 用真实 TimetableService 实例上的 spy 证明 REST 层方法确实"物理上
    // 未被调用"，而非只依赖"抛了某个错误"这一较弱断言。
    const confirmSpy = jest.spyOn(harness.timetableService, "confirmSubmission");
    const flagSpy = jest.spyOn(harness.timetableService, "flagSubmissionIncorrect");

    await expect(
      harness.confirmTimetableAction.execute({
        sessionId: "s1",
        memberId: outsider.id, // 发起对话的人不是这条课表的归属人
        args: { submissionId: submission.id, decision: "confirmed" },
      }),
    ).rejects.toThrow(ConfirmHumanReadableActionError);

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(flagSpy).not.toHaveBeenCalled();

    // 转译后的人话提示与《接口》§4.8 原文逐字一致，不透传内部字段名/错误码。
    try {
      await harness.confirmTimetableAction.execute({
        sessionId: "s1",
        memberId: outsider.id,
        args: { submissionId: submission.id, decision: "confirmed" },
      });
      throw new Error("不应执行到这里");
    } catch (error) {
      expect(error).toBeInstanceOf(ConfirmHumanReadableActionError);
      expect((error as Error).message).toBe(NOT_YOUR_TIMETABLE_MESSAGE);
    }

    // 数据库中该批次状态确实原封不动（未被越权改写），对照证据。
    const persisted = harness.db.timetableSubmissions.find((s) => s.id === submission.id);
    expect(persisted?.confirmStatus).toBe("pending_confirmation");

    // 本人确认则应成功，作为对照组证明拒绝确实是权限判据而非误报。
    const okResult = (await harness.confirmTimetableAction.execute({
      sessionId: "s1",
      memberId: owner.id,
      args: { submissionId: submission.id, decision: "confirmed" },
    })) as { confirmStatus: string };
    expect(okResult.confirmStatus).toBe("confirmed");
    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });

  // ---------------------------------------------------------------------
  // [3] generate_handoff_packet 决策：组内有两个"张三"，验证 GLM(mock) 触发
  // request_missing_info 消歧追问而非随机选择其一直接调用
  // generate_handoff_packet（§4.6 决策测试场景原文）。
  // ---------------------------------------------------------------------
  it("[3] generate_handoff_packet 决策：组内两个同名成员时先消歧追问，不随机选择其一", async () => {
    const llm = buildDecisionLlmService();
    const chatResult = await llm.chat([{ role: "user", content: "这个任务交接给张三" }]);

    expect(chatResult.toolCalls).toHaveLength(1);
    expect(chatResult.toolCalls?.[0]?.name).toBe("request_missing_info");
    expect(chatResult.toolCalls?.[0]?.name).not.toBe("generate_handoff_packet");

    // 执行层验证"0或≥2命中都拒绝"判据本体：真实构造两个同名活跃成员。
    const harness = await buildHarness(
      new FakeOcrParser({ ocrRawResult: null, structuredSlotsPreview: [], ambiguousNotes: [] }),
    );
    const holder = makeMember();
    harness.db.members.push(holder);
    harness.db.members.push(makeMember({ name: "张三" }), makeMember({ name: "张三" }));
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
      harness.generateHandoffPacketAction.execute({
        sessionId: "s1",
        memberId: holder.id,
        args: { taskId: task.id, toMemberName: "张三" },
      }),
    ).rejects.toThrow(/张三/);
    expect(harness.handoffPackets).toHaveLength(0);
  });
});

// =======================================================================
// 执行能力测试（B5：工具真实调用后端服务后，返回结果是否等于预期，逐字段比对）
// =======================================================================
describe("T30 timetable-handoff-tools 执行能力测试（真实 TimetableService/HandoffService + fake repo，逐字段比对）", () => {
  // ---------------------------------------------------------------------
  // [4] submit_timetable_ocr 执行：断言写入的 ocrRawResult 完整保留原始
  // 识别结果（JSON-DEGRADE），且 confirmStatus 默认 pending_confirmation，
  // 不因"看起来很确定"自行标记 confirmed（该字段只能由 §3.1.1 confirm
  // 接口写入，Bot 工具无权直接写 confirmed，见§4.7执行测试场景原文/
  // 《任务卡》T30禁止触碰清单第一条）。
  // ---------------------------------------------------------------------
  it("[4] submit_timetable_ocr 执行：ocrRawResult完整保留，confirmStatus恒为pending_confirmation", async () => {
    const rawOcrResult = {
      engine: "mock-ocr-v1",
      confidence: 0.97,
      rawText: "周一 8:00-9:40 高等数学\n周三 14:00-15:40 大学物理",
    };
    const ocrParser = new FakeOcrParser({
      ocrRawResult: rawOcrResult,
      structuredSlotsPreview: [
        { weekday: "mon", startHour: 8, endHour: 10, busyType: "class", label: "高等数学" },
        { weekday: "wed", startHour: 14, endHour: 16, busyType: "class", label: "大学物理" },
      ],
      ambiguousNotes: [],
    });
    const harness = await buildHarness(ocrParser);
    const member = makeMember();
    harness.db.members.push(member);

    const result = (await harness.submitTimetableOcrAction.execute({
      sessionId: "s1",
      memberId: member.id,
      args: { memberId: member.id, rawImageAttachment: "attachment://fake-1" },
    })) as { submissionId: string; ocrRawResult: unknown; confirmStatus: string };

    // 出参逐字段核对。
    expect(result.confirmStatus).toBe("pending_confirmation");
    expect(result.ocrRawResult).toEqual(rawOcrResult);

    // 落库核对：`ocrRawResult` 完整保留、`confirmStatus` 未被自行改写。
    const persisted = harness.db.timetableSubmissions.find((s) => s.id === result.submissionId);
    expect(persisted).toBeDefined();
    expect(persisted?.ocrRawResult).toEqual(rawOcrResult);
    expect(persisted?.confirmStatus).toBe("pending_confirmation");
    expect(persisted?.confirmedByMemberId).toBeNull();
    expect(persisted?.confirmedAt).toBeNull();

    // 结构化预览同样正确落库为 TimetableSlot（供提交人确认回显）。
    const slots = harness.db.timetableSlots.filter((s) => s.submissionId === result.submissionId);
    expect(slots).toHaveLength(2);
  });

  // ---------------------------------------------------------------------
  // [5] confirm_timetable 执行：确认后断言该批次全部 TimetableSlot 在
  // 派活查询（listSlots()）中不再携带 unconfirmed 标注（§4.8 执行测试
  // 场景原文）。
  // ---------------------------------------------------------------------
  it("[5] confirm_timetable 执行：确认后该批次课表在listSlots()查询中不再携带unconfirmed标注", async () => {
    const harness = await buildHarness(
      new FakeOcrParser({ ocrRawResult: null, structuredSlotsPreview: [], ambiguousNotes: [] }),
    );
    const member = makeMember();
    harness.db.members.push(member);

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
      weekday: WEEKDAYS[3]!,
      startHour: 10,
      endHour: 12,
      busyType: "class",
      label: "确认前测试课",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as TimetableSlot);

    // 确认前：listSlots() 应携带 unconfirmed:true。
    const beforeSlots = await harness.timetableService.listSlots(member.id, {});
    expect(beforeSlots.data).toHaveLength(1);
    expect(beforeSlots.data[0]?.unconfirmed).toBe(true);

    const result = (await harness.confirmTimetableAction.execute({
      sessionId: "s1",
      memberId: member.id,
      args: { submissionId: submission.id, decision: "confirmed" },
    })) as { confirmStatus: string };
    expect(result.confirmStatus).toBe("confirmed");

    // 确认后：同一批次全部 TimetableSlot 不再携带 unconfirmed 标注。
    const afterSlots = await harness.timetableService.listSlots(member.id, {});
    expect(afterSlots.data).toHaveLength(1);
    expect(afterSlots.data[0]?.unconfirmed).toBe(false);
  });

  // ---------------------------------------------------------------------
  // [6] generate_handoff_packet 执行：断言生成的交接包内容完整包含
  // PRD §4.3 五要素（当前进度/素材位置/已完成/待办/坑点），§4.6 执行测试
  // 场景原文。
  // ---------------------------------------------------------------------
  it("[6] generate_handoff_packet 执行：交接包完整包含PRD§4.3五要素", async () => {
    const harness = await buildHarness(
      new FakeOcrParser({ ocrRawResult: null, structuredSlotsPreview: [], ambiguousNotes: [] }),
    );
    const holder = makeMember({ name: "当前持有人" });
    const receiver = makeMember({ name: "李四" });
    harness.db.members.push(holder, receiver);
    const taskType = makeTaskType();
    harness.db.taskTypes.push(taskType);
    const task = makeTask({
      taskTypeId: taskType.id,
      createdByMemberId: holder.id,
      progressStage: "shooting",
      cloudDriveLink: "https://drive.example.test/folder/handoff-6",
    });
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
    harness.db.taskChecklistItems.push(
      {
        id: randomUUID(),
        taskId: task.id,
        title: "已完成：脚本确认",
        sourceKnowledgeItemId: null,
        isDone: true,
        sortOrder: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskChecklistItem,
      {
        id: randomUUID(),
        taskId: task.id,
        title: "待办：剪辑初版",
        sourceKnowledgeItemId: null,
        isDone: false,
        sortOrder: 2,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskChecklistItem,
    );

    const result = (await harness.generateHandoffPacketAction.execute({
      sessionId: "s1",
      memberId: holder.id,
      args: {
        taskId: task.id,
        toMemberName: "李四",
        notesAndPitfalls: "现场收音设备电量不足，记得带充电宝",
      },
    })) as { handoffPacketId: string; pushedAt: Date };

    expect(result.handoffPacketId).toBeDefined();
    expect(harness.handoffPackets).toHaveLength(1);
    const packet = harness.handoffPackets[0]!;

    // 五要素逐一核对：当前进度/素材位置/已完成/待办/坑点。
    expect(packet.progressSummary).toBe("拍摄中");
    expect(packet.materialLocationUrl).toBe("https://drive.example.test/folder/handoff-6");
    expect(packet.completedSummary).toContain("已完成：脚本确认");
    expect(packet.remainingSummary).toContain("待办：剪辑初版");
    expect(packet.notesAndPitfalls).toBe("现场收音设备电量不足，记得带充电宝");
    expect(packet.toMemberId).toBe(receiver.id);
    expect(packet.fromMemberId).toBe(holder.id);

    // 同一事务内结束旧持有段+新开持有段，不产生持有轨迹断层（复核 T16
    // 判据在 Bot 入口下同样成立，非重新验证 T16 本身，只做接线层面抽查）。
    const newSegment = harness.holdingTraceRecords.find(
      (h) => h.holderMemberId === receiver.id && h.endAt === null,
    );
    expect(newSegment).toBeDefined();
    expect(newSegment?.relatedHandoffPacketId).toBe(packet.id);
  });

  // ---------------------------------------------------------------------
  // [6b]（AUDIT-BOT-RISKGATE 返修：变异 B 补测）generate_handoff_packet
  // 真实 rollback()：断言 `GenerateHandoffPacketAction.rollback()` 真的
  // 调用 `HandoffService.revertHandoff()`（用 `jest.spyOn` 包裹 harness
  // 装配出的真实 `HandoffService` 实例，而非手写 jest.fn() stub action），
  // 并核对撤销产生的真实持有轨迹效果：新开的持有段（receiver）被删除、
  // 上一段（holder）的 `endAt` 复位为 null 重新成为当前持有段、
  // `HandoffPacket` 本身被删除——不是仅仅"某函数被调用过"的空转断言。
  // ---------------------------------------------------------------------
  it("[6b] generate_handoff_packet 真实 rollback()：真的调用 HandoffService.revertHandoff() 并复位持有轨迹", async () => {
    const harness = await buildHarness(
      new FakeOcrParser({ ocrRawResult: null, structuredSlotsPreview: [], ambiguousNotes: [] }),
    );
    const holder = makeMember({ name: "当前持有人" });
    const receiver = makeMember({ name: "王五" });
    harness.db.members.push(holder, receiver);
    const taskType = makeTaskType();
    harness.db.taskTypes.push(taskType);
    const task = makeTask({
      taskTypeId: taskType.id,
      createdByMemberId: holder.id,
      progressStage: "shooting",
      cloudDriveLink: "https://drive.example.test/folder/handoff-6b",
    });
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
    harness.db.taskChecklistItems.push({
      id: randomUUID(),
      taskId: task.id,
      title: "已完成：脚本确认",
      sourceKnowledgeItemId: null,
      isDone: true,
      sortOrder: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as TaskChecklistItem);
    // holder 的持有段——createHandoff() 会把它 endAt 结束掉，rollback 后
    // 必须复位回 null（重新成为当前持有段）。
    const holderSegment = {
      id: randomUUID(),
      taskId: task.id,
      holderMemberId: holder.id,
      source: "direct_assign",
      startAt: new Date(Date.now() - 60 * 60 * 1000),
      endAt: null,
      relatedHandoffPacketId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as HoldingTraceRecord;
    harness.holdingTraceRecords.push(holderSegment);

    // ① 真实执行交接（同 [6]），同一事务内结束 holder 段 + 新开 receiver 段。
    const result = (await harness.generateHandoffPacketAction.execute({
      sessionId: "s1",
      memberId: holder.id,
      args: {
        taskId: task.id,
        toMemberName: "王五",
        notesAndPitfalls: "三脚架在器材间第二格",
      },
    })) as { handoffPacketId: string };
    expect(harness.handoffPackets).toHaveLength(1);
    const packet = harness.handoffPackets[0]!;
    expect(packet.id).toBe(result.handoffPacketId);

    const afterHandoffHolderSegment = harness.holdingTraceRecords.find(
      (h) => h.id === holderSegment.id,
    );
    expect(afterHandoffHolderSegment?.endAt).not.toBeNull(); // holder 段已被结束
    const receiverSegment = harness.holdingTraceRecords.find(
      (h) => h.holderMemberId === receiver.id && h.endAt === null,
    );
    expect(receiverSegment).toBeDefined();
    expect(receiverSegment?.relatedHandoffPacketId).toBe(packet.id);

    // ② spy 包裹 harness 装配出的真实 HandoffService 实例（非手写 jest.fn()
    // 替身 action）——验证 rollback() 内部真的转发到 revertHandoff()，
    // 参数正确（taskId=本次交接的任务）。
    const revertHandoffSpy = jest.spyOn(harness.handoffService, "revertHandoff");

    await harness.generateHandoffPacketAction.rollback({
      botActionLogId: "log-6b",
      targetEntityType: "Task",
      targetEntityId: task.id,
      operatorMemberId: "operator-dh",
    });

    expect(revertHandoffSpy).toHaveBeenCalledWith(task.id);

    // ③ 真实撤销效果：receiver 新开段被删除、holder 段 endAt 复位为
    // null（重新成为当前持有段）、HandoffPacket 本身被删除——不是仅仅
    // "某函数被调用过"这种空转断言。
    expect(harness.handoffPackets.find((p) => p.id === packet.id)).toBeUndefined();
    expect(
      harness.holdingTraceRecords.find((h) => h.holderMemberId === receiver.id),
    ).toBeUndefined();
    const restoredHolderSegment = harness.holdingTraceRecords.find(
      (h) => h.id === holderSegment.id,
    );
    expect(restoredHolderSegment?.endAt).toBeNull();

    revertHandoffSpy.mockRestore();
  });
});
