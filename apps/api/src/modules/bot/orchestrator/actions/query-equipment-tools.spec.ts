// `query-equipment-tools.spec.ts` — 《任务卡》T31 step→verify 序列第2/3步：
// 决策能力测试（模糊项目名查询消歧1条+借设备未指定型号追问1条+同名同类别
// 多台在借消歧1条=3条）+ 执行能力测试（干事查设备位置不泄露他人隐私1条+
// 时段冲突场景化文案复用PRD§7示例1条+归还后逾期痕迹保留1条=3条）= N≥6。
//
// 结构同 T29 `task-tools.spec.ts`：
// - "决策能力"describe：真实 `LlmService.chat()` + `MockProvider` +
//   `query-equipment-tools.mock-rules.ts` 固定规则。
// - "执行能力"describe：直接调用各 `action.execute()`，用真实
//   `TimetableService`/`DashboardService`/`EquipmentService` + fake repo。
//
// [1] query_data 决策：模糊项目名"毕业季项目进度？"→ 消歧追问（多个同名项目）
// [2] request_equipment_borrow 决策："我要借相机"未指定型号/时间 → 先追问
// [3] return_equipment 决策：同名同类别多台在借 → 消歧追问
// [4] query_data 执行：干事查"XX相机在谁手里"，不泄露借用人其他隐私，只返回台账允许字段
// [5] request_equipment_borrow 执行：时段冲突时场景化文案，不透传 RESOURCE_CONFLICT
// [6] return_equipment 执行：归还后 Equipment.status 回到 available，overdueReminderSentAt 历史保留
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";

import { TimetableService } from "../../../org/timetable/timetable.service";
import { DashboardService } from "../../../dashboard/dashboard.service";
import { EquipmentService } from "../../../equipment/equipment.service";
import { Member } from "../../../org/entities/member.entity";
import { RoleAssignment } from "../../../org/entities/role-assignment.entity";
import { ImAccountBinding } from "../../../org/entities/im-account-binding.entity";
import { TimetableSlot } from "../../../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../../../org/timetable/entities/timetable-submission.entity";
import { ProjectMember } from "../../../project/entities/project-member.entity";
import { Project } from "../../../project/entities/project.entity";
import { Task } from "../../../task/entities/task.entity";
import { TaskType } from "../../../task/entities/task-type.entity";
import { TaskAssignment } from "../../../task/entities/task-assignment.entity";
import { EquipmentCategory } from "../../../equipment/entities/equipment-category.entity";
import { Equipment } from "../../../equipment/entities/equipment.entity";
import { BorrowRecord } from "../../../equipment/entities/borrow-record.entity";
import { ContributionLedgerEntry } from "../../../contribution/entities/contribution-ledger-entry.entity";
import { ApprovalRecord } from "../../../approval/entities/approval-record.entity";
import { ApprovalService } from "../../../approval/approval.service";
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
import { makeFakeRepo } from "../../../task/test-support/fake-task-db";
// C-4（docs/17 §2 波C）补充：`TimetableService`/`EquipmentService` 现均注入
// 真实 `FilesService`（fileId 存在性校验），需装配其完整依赖面（`UploadedFile`
// 仓储；`BorrowRecord`/`TimetableSubmission` 本 harness 已有 fake repo 可
// 直接复用）。
import { FilesService } from "../../../files/files.service";
import { UploadedFile } from "../../../files/entities/uploaded-file.entity";

import { LlmService } from "../../../llm/llm.service";
import { MockProvider } from "../../../llm/providers/mock.provider";
import { ReplayProvider } from "../../../llm/providers/replay.provider";
import { GlmProvider } from "../../../llm/providers/glm.provider";
import { QUERY_EQUIPMENT_TOOLS_MOCK_RULES } from "./query-equipment-tools.mock-rules";

import { QueryDataAction } from "./query-data.action";
import { RequestEquipmentBorrowAction, HumanReadableBorrowError } from "./request-equipment-borrow.action";
import { ReturnEquipmentAction } from "./return-equipment.action";
import type { DisambiguationResult } from "./query-data.action";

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

function makeProject(overrides: Partial<Project> = {}): Project {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    name: "毕业季晚会",
    goal: null,
    department: "video",
    startAt: new Date("2026-06-01"),
    endAt: new Date("2026-08-01"),
    status: "active",
    wrapupReportKnowledgeItemId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Project;
}

let categoryNameSeq = 0;
function makeEquipmentCategory(overrides: Partial<EquipmentCategory> = {}): EquipmentCategory {
  categoryNameSeq += 1;
  return {
    id: randomUUID(),
    name: `相机类别-${categoryNameSeq}`,
    tier: "low_value",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as EquipmentCategory;
}

function makeEquipment(overrides: Partial<Equipment> = {}): Equipment {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    assetNo: `EQ-${id.slice(0, 8)}`,
    categoryId: randomUUID(),
    name: "佳能相机",
    status: "available",
    location: "器材室A柜",
    responsibleMemberId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Equipment;
}

function makeBorrowRecord(overrides: Partial<BorrowRecord> = {}): BorrowRecord {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    equipmentId: randomUUID(),
    borrowerMemberId: randomUUID(),
    relatedTaskId: null,
    requestedStartAt: new Date("2026-07-10T09:00:00.000Z"),
    requestedEndAt: new Date("2026-07-10T18:00:00.000Z"),
    approvedByMemberId: null,
    conditionPhotoAttachment: null,
    signatureAttachment: null,
    status: "picked_up",
    pickedUpAt: new Date(),
    returnedAt: null,
    overdueReminderSentAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as BorrowRecord;
}

interface Harness {
  members: Member[];
  roleAssignments: RoleAssignment[];
  projects: Project[];
  equipmentCategories: EquipmentCategory[];
  equipment: Equipment[];
  borrowRecords: BorrowRecord[];
  tasks: Task[];
  taskAssignments: TaskAssignment[];
  timetableSlots: TimetableSlot[];
  queryDataAction: QueryDataAction;
  requestEquipmentBorrowAction: RequestEquipmentBorrowAction;
  returnEquipmentAction: ReturnEquipmentAction;
}

/**
 * 照 T29 `task-tools.spec.ts` `buildHarness()` 同一模式：真实
 * `TimetableService`/`DashboardService`/`EquipmentService`（+
 * `EquipmentService` 依赖链 `ApprovalService`→`EscalationService`→
 * `NotificationService`→...，与 T29 harness 完全同一条链，直接复用）+
 * fake repo，不引入整个 Nest Module（避免拖入 `PrivacyModule`/
 * `DiscoveryModule` 等模块级依赖面）。
 */
async function buildHarness(): Promise<Harness> {
  const members: Member[] = [];
  const roleAssignments: RoleAssignment[] = [];
  const imAccountBindings: ImAccountBinding[] = [];
  const projects: Project[] = [];
  const equipmentCategories: EquipmentCategory[] = [];
  const equipment: Equipment[] = [];
  const borrowRecords: BorrowRecord[] = [];
  const tasks: Task[] = [];
  const taskTypes: TaskType[] = [];
  const taskAssignments: TaskAssignment[] = [];
  const timetableSlots: TimetableSlot[] = [];
  const timetableSubmissions: TimetableSubmission[] = [];
  const projectMembers: ProjectMember[] = [];
  const contributionLedgerEntries: ContributionLedgerEntry[] = [];
  const approvalRecords: ApprovalRecord[] = [];
  const notificationRules: NotificationRule[] = [];
  const notificationRecords: NotificationRecord[] = [];
  const escalationRecords: EscalationRecord[] = [];
  const uploadedFiles: UploadedFile[] = [];

  const moduleRef = await Test.createTestingModule({
    providers: [
      TimetableService,
      DashboardService,
      EquipmentService,
      ApprovalService,
      EscalationService,
      NotificationService,
      ...notificationDeliveryTestProviders(),
      RulesEngineService,
      QuietHoursService,
      DailyDigestBufferService,
      // C-4 补充：真实 `FilesService`（不 mock）。
      FilesService,
      { provide: IM_CHANNEL_REGISTRY, useValue: { feishu: undefined } },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(roleAssignments) },
      { provide: getRepositoryToken(ImAccountBinding), useValue: makeFakeRepo(imAccountBindings) },
      { provide: getRepositoryToken(TimetableSlot), useValue: makeFakeRepo(timetableSlots) },
      {
        provide: getRepositoryToken(TimetableSubmission),
        useValue: makeFakeRepo(timetableSubmissions),
      },
      { provide: getRepositoryToken(ProjectMember), useValue: makeFakeRepo(projectMembers) },
      { provide: getRepositoryToken(Project), useValue: makeFakeRepo(projects) },
      { provide: getRepositoryToken(Task), useValue: makeFakeRepo(tasks) },
      { provide: getRepositoryToken(TaskType), useValue: makeFakeRepo(taskTypes) },
      { provide: getRepositoryToken(TaskAssignment), useValue: makeFakeRepo(taskAssignments) },
      {
        provide: getRepositoryToken(EquipmentCategory),
        useValue: makeFakeRepo(equipmentCategories),
      },
      { provide: getRepositoryToken(Equipment), useValue: makeFakeRepo(equipment) },
      { provide: getRepositoryToken(BorrowRecord), useValue: makeFakeRepo(borrowRecords) },
      {
        provide: getRepositoryToken(ContributionLedgerEntry),
        useValue: makeFakeRepo(contributionLedgerEntries),
      },
      { provide: getRepositoryToken(ApprovalRecord), useValue: makeFakeRepo(approvalRecords) },
      { provide: getRepositoryToken(NotificationRule), useValue: makeFakeRepo(notificationRules) },
      {
        provide: getRepositoryToken(NotificationRecord),
        useValue: makeFakeRepo(notificationRecords),
      },
      {
        provide: getRepositoryToken(EscalationRecord),
        useValue: makeFakeRepo(escalationRecords),
      },
      // C-4 补充：`FilesService` 完整依赖面。
      { provide: getRepositoryToken(UploadedFile), useValue: makeFakeRepo(uploadedFiles) },
    ],
  }).compile();

  const timetableService = moduleRef.get(TimetableService);
  const dashboardService = moduleRef.get(DashboardService);
  const equipmentService = moduleRef.get(EquipmentService);
  const projectRepo = moduleRef.get(getRepositoryToken(Project));
  const borrowRecordRepo = moduleRef.get(getRepositoryToken(BorrowRecord));
  const equipmentRepo = moduleRef.get(getRepositoryToken(Equipment));

  const queryDataAction = new QueryDataAction(
    timetableService,
    dashboardService,
    equipmentService,
    projectRepo,
  );
  const requestEquipmentBorrowAction = new RequestEquipmentBorrowAction(equipmentService);
  const returnEquipmentAction = new ReturnEquipmentAction(
    equipmentService,
    borrowRecordRepo,
    equipmentRepo,
  );

  return {
    members,
    roleAssignments,
    projects,
    equipmentCategories,
    equipment,
    borrowRecords,
    tasks,
    taskAssignments,
    timetableSlots,
    queryDataAction,
    requestEquipmentBorrowAction,
    returnEquipmentAction,
  };
}

/** 决策测试专用：真实 `LlmService` + `MockProvider` + T31 固定规则集，产出可断言的完整 transcript。 */
function buildDecisionLlmService(): LlmService {
  const mockProvider = new MockProvider();
  for (const rule of QUERY_EQUIPMENT_TOOLS_MOCK_RULES) {
    mockProvider.registerRule(rule);
  }
  process.env.LLM_PROVIDER = "mock";
  return new LlmService(mockProvider, new ReplayProvider(), new GlmProvider());
}

// =======================================================================
// 决策能力测试（B4：给定提示词/上下文/约束条件，AI 是否做出正确判断）
// =======================================================================
describe("T31 query-equipment-tools 决策能力测试（mock 阶段验证工具选择逻辑，《接口设计》§4.0第5点）", () => {
  const originalEnv = process.env.LLM_PROVIDER;
  afterEach(() => {
    process.env.LLM_PROVIDER = originalEnv;
  });

  // ---------------------------------------------------------------------
  // [1] query_data 决策：模糊项目名"毕业季项目进度？"→ 验证 GLM 正确映射到
  // project_progress 并解析出项目名称做模糊匹配（《接口》§4.9 决策测试场景
  // 原文）；执行层验证"匹配到多个同名项目触发消歧追问"这一判据本体。
  // ---------------------------------------------------------------------
  it("[1] query_data 决策：模糊项目名查询正确映射到project_progress，多个同名项目触发消歧追问", async () => {
    const llm = buildDecisionLlmService();
    const chatResult = await llm.chat([{ role: "user", content: "毕业季项目进度？" }]);

    expect(chatResult.toolCalls).toHaveLength(1);
    expect(chatResult.toolCalls?.[0]?.name).toBe("query_data");
    const args = chatResult.toolCalls?.[0]?.arguments as {
      queryType: string;
      filters: { projectName: string };
    };
    expect(args.queryType).toBe("project_progress");
    expect(args.filters.projectName).toBe("毕业季");

    // 执行层：构造两个同名"毕业季"项目，验证消歧追问判据本体。
    const harness = await buildHarness();
    const caller = makeMember();
    harness.members.push(caller);
    harness.projects.push(
      makeProject({ name: "毕业季晚会摄影组" }),
      makeProject({ name: "毕业季晚会摄像组" }),
    );

    const result = (await harness.queryDataAction.execute({
      sessionId: "s1",
      memberId: caller.id,
      args: { queryType: "project_progress", filters: { projectName: "毕业季" } },
    })) as DisambiguationResult;

    expect(result.disambiguationNeeded).toBe(true);
    expect(result.candidates).toHaveLength(2);
    expect(result.question).toContain("毕业季");
  });

  // ---------------------------------------------------------------------
  // [2] request_equipment_borrow 决策："我要借相机"未指定型号/时间，验证
  // GLM 是否正确追问而非随意挑选台账中第一台相机提交申请（《接口》§4.13
  // 决策测试场景原文）；执行层验证"多台可借同名设备触发消歧"判据本体
  // （禁止触碰清单第二条核心落点：不存在"匹配多台默认取第一条"分支）。
  // ---------------------------------------------------------------------
  it("[2] request_equipment_borrow 决策：未指定型号/时间时先追问，不直接提交申请", async () => {
    const llm = buildDecisionLlmService();
    const chatResult = await llm.chat([{ role: "user", content: "我要借相机" }]);

    expect(chatResult.toolCalls).toHaveLength(1);
    expect(chatResult.toolCalls?.[0]?.name).toBe("request_missing_info");
    expect(chatResult.toolCalls?.[0]?.name).not.toBe("request_equipment_borrow");
    const args = chatResult.toolCalls?.[0]?.arguments as { missingFields: string[] };
    expect(args.missingFields).toEqual(
      expect.arrayContaining(["equipmentName", "requestedStartAt", "requestedEndAt"]),
    );

    // 执行层：台账中有两台同名"相机"均可借，验证不会默认取第一条，而是消歧追问。
    const harness = await buildHarness();
    const category = makeEquipmentCategory({ tier: "low_value" });
    harness.equipmentCategories.push(category);
    harness.equipment.push(
      makeEquipment({ name: "佳能相机", categoryId: category.id, status: "available" }),
      makeEquipment({ name: "佳能相机", categoryId: category.id, status: "available" }),
    );

    const result = (await harness.requestEquipmentBorrowAction.execute({
      sessionId: "s1",
      memberId: "caller",
      args: {
        equipmentName: "相机",
        requestedStartAt: "2026-07-11T09:00:00.000Z",
        requestedEndAt: "2026-07-11T18:00:00.000Z",
      },
    })) as DisambiguationResult;

    expect(result.disambiguationNeeded).toBe(true);
    expect(result.candidates).toHaveLength(2);
  });

  // ---------------------------------------------------------------------
  // [3] return_equipment 决策：用户名下同时有多台借用中设备且只说"我把
  // 相机还了"，验证是否正确消歧到具体哪一条 BorrowRecord（《接口》§4.14
  // 决策测试场景原文：若有多台同类别在借必须追问）。
  // ---------------------------------------------------------------------
  it("[3] return_equipment 决策：同名同类别多台在借时必须消歧追问，不擅自选一台归还", async () => {
    const llm = buildDecisionLlmService();
    const chatResult = await llm.chat([{ role: "user", content: "我把相机还了" }]);

    expect(chatResult.toolCalls).toHaveLength(1);
    expect(chatResult.toolCalls?.[0]?.name).toBe("return_equipment");
    const args = chatResult.toolCalls?.[0]?.arguments as {
      equipmentName: string;
      borrowRecordId?: string;
    };
    expect(args.equipmentName).toBe("相机");
    // GLM 本身不猜测具体某条 borrowRecordId，交由编排层解析消歧。
    expect(args.borrowRecordId).toBeUndefined();

    // 执行层：调用者名下有两台同名"相机"在借中，验证消歧追问判据本体。
    const harness = await buildHarness();
    const caller = makeMember();
    harness.members.push(caller);
    const category = makeEquipmentCategory();
    harness.equipmentCategories.push(category);
    const cam1 = makeEquipment({ name: "佳能相机", categoryId: category.id, status: "borrowed" });
    const cam2 = makeEquipment({ name: "尼康相机", categoryId: category.id, status: "borrowed" });
    harness.equipment.push(cam1, cam2);
    harness.borrowRecords.push(
      makeBorrowRecord({ equipmentId: cam1.id, borrowerMemberId: caller.id, status: "picked_up" }),
      makeBorrowRecord({ equipmentId: cam2.id, borrowerMemberId: caller.id, status: "picked_up" }),
    );

    const result = (await harness.returnEquipmentAction.execute({
      sessionId: "s1",
      memberId: caller.id,
      args: { equipmentName: "相机" },
    })) as DisambiguationResult;

    expect(result.disambiguationNeeded).toBe(true);
    expect(result.candidates).toHaveLength(2);
    expect(result.question).toContain("相机");
  });
});

// =======================================================================
// 执行能力测试（B5：工具真实调用后端服务后，返回结果是否等于预期，逐字段比对）
// =======================================================================
describe("T31 query-equipment-tools 执行能力测试（真实 §3 服务层 + fake repo，逐字段比对）", () => {
  // ---------------------------------------------------------------------
  // [4] query_data 执行：干事身份问"XX相机在谁手里"（equipment_location），
  // 断言返回结果不泄露与设备无关的其他干事隐私数据（《数据模型》§16
  // blocking STOP 点），只返回设备台账本身允许的字段（《接口》§4.9 执行
  // 测试场景原文）——本用例同时构造一条 BorrowRecord 证明即便存在借用
  // 记录，出参也不携带 borrowerMemberId/relatedTaskId 等字段。
  // ---------------------------------------------------------------------
  it("[4] query_data 执行：equipment_location查询不泄露借用人隐私，只返回台账允许字段", async () => {
    const harness = await buildHarness();
    const staff = makeMember({ baseRole: "staff" });
    harness.members.push(staff);
    const borrower = makeMember();
    harness.members.push(borrower);
    const category = makeEquipmentCategory();
    harness.equipmentCategories.push(category);
    const cam = makeEquipment({
      name: "佳能相机",
      categoryId: category.id,
      status: "borrowed",
      location: "毕业季晚会现场",
    });
    harness.equipment.push(cam);
    // 该设备正被 borrower 借用，且 borrower 名下还有其他任务关联——
    // 这些信息不得通过 equipment_location 查询泄露。
    harness.borrowRecords.push(
      makeBorrowRecord({
        equipmentId: cam.id,
        borrowerMemberId: borrower.id,
        relatedTaskId: "task-secret-1",
        status: "picked_up",
      }),
    );

    const result = (await harness.queryDataAction.execute({
      sessionId: "s1",
      memberId: staff.id,
      args: { queryType: "equipment_location", filters: { equipmentName: "佳能相机" } },
    })) as { equipment: Record<string, unknown>[] };

    expect(result.equipment).toHaveLength(1);
    const entry = result.equipment[0]!;
    // 只允许台账本身字段。
    expect(Object.keys(entry).sort()).toEqual(
      ["assetNo", "id", "location", "name", "status"].sort(),
    );
    expect(entry.name).toBe("佳能相机");
    expect(entry.location).toBe("毕业季晚会现场");
    // 显式断言不含借用人/关联任务等隐私字段。
    expect(entry).not.toHaveProperty("borrowerMemberId");
    expect(entry).not.toHaveProperty("relatedTaskId");
    expect(JSON.stringify(result)).not.toContain(borrower.id);
    expect(JSON.stringify(result)).not.toContain("task-secret-1");
  });

  // ---------------------------------------------------------------------
  // [5] request_equipment_borrow 执行：目标时段已被占用时，断言 Bot 回复
  // 直接复用 PRD §7 示例场景化文案风格，不透传 RESOURCE_CONFLICT 原始
  // 错误码（《接口》§4.13 执行测试场景原文）。
  // ---------------------------------------------------------------------
  it("[5] request_equipment_borrow 执行：时段冲突时场景化文案，不透传RESOURCE_CONFLICT错误码", async () => {
    const harness = await buildHarness();
    const category = makeEquipmentCategory({ tier: "low_value" });
    harness.equipmentCategories.push(category);
    const cam = makeEquipment({ name: "稳定器", categoryId: category.id, status: "available" });
    harness.equipment.push(cam);
    // 已有一条占用该时段的借用记录。
    harness.borrowRecords.push(
      makeBorrowRecord({
        equipmentId: cam.id,
        status: "picked_up",
        requestedStartAt: new Date("2026-07-12T09:00:00.000Z"),
        requestedEndAt: new Date("2026-07-12T18:00:00.000Z"),
      }),
    );

    await expect(
      harness.requestEquipmentBorrowAction.execute({
        sessionId: "s1",
        memberId: "caller2",
        args: {
          equipmentName: "稳定器",
          requestedStartAt: "2026-07-12T10:00:00.000Z",
          requestedEndAt: "2026-07-12T12:00:00.000Z",
        },
      }),
    ).rejects.toThrow(HumanReadableBorrowError);

    try {
      await harness.requestEquipmentBorrowAction.execute({
        sessionId: "s1",
        memberId: "caller2",
        args: {
          equipmentName: "稳定器",
          requestedStartAt: "2026-07-12T10:00:00.000Z",
          requestedEndAt: "2026-07-12T12:00:00.000Z",
        },
      });
      throw new Error("不应执行到这里");
    } catch (error) {
      expect(error).toBeInstanceOf(HumanReadableBorrowError);
      const message = (error as Error).message;
      expect(message).not.toContain("RESOURCE_CONFLICT");
      expect(message).not.toContain("resourceConflict");
      // 复用 EquipmentService.createBorrowRecord() 已场景化的人话文案。
      expect(message).toContain("已经被别人借走了");
    }
  });

  // ---------------------------------------------------------------------
  // [6] return_equipment 执行：归还后断言 Equipment.status 回到
  // available，且逾期记录（若有）正确保留 overdueReminderSentAt 历史，
  // 不因归还而清空逾期痕迹（《接口》§4.14 执行测试场景原文，供贡献度
  // 扣分依据）。
  // ---------------------------------------------------------------------
  it("[6] return_equipment 执行：归还后设备状态回到available，overdueReminderSentAt历史保留", async () => {
    const harness = await buildHarness();
    const caller = makeMember();
    harness.members.push(caller);
    const category = makeEquipmentCategory();
    harness.equipmentCategories.push(category);
    const cam = makeEquipment({ name: "航拍无人机", categoryId: category.id, status: "borrowed" });
    harness.equipment.push(cam);
    const sentAt = new Date("2026-07-05T08:00:00.000Z");
    const record = makeBorrowRecord({
      equipmentId: cam.id,
      borrowerMemberId: caller.id,
      status: "overdue",
      overdueReminderSentAt: sentAt,
    });
    harness.borrowRecords.push(record);

    const result = (await harness.returnEquipmentAction.execute({
      sessionId: "s1",
      memberId: caller.id,
      args: { borrowRecordId: record.id },
    })) as { returned: boolean; returnedAt: Date };

    expect(result.returned).toBe(true);
    expect(result.returnedAt).toBeInstanceOf(Date);

    const persistedEquipment = harness.equipment.find((e) => e.id === cam.id);
    expect(persistedEquipment?.status).toBe("available");

    const persistedRecord = harness.borrowRecords.find((r) => r.id === record.id);
    expect(persistedRecord?.status).toBe("returned");
    // 逾期痕迹不因归还而清空——`returnBorrowRecord()` 从不触碰该字段。
    expect(persistedRecord?.overdueReminderSentAt).toEqual(sentAt);
  });
});
