// `task.spec.ts` — 《任务卡》T12 step6/验证命令，覆盖《接口》§3.2 表格全部
// 14 个端点的"正常/异常测试要点"（含表格"错误语义"列中与正常/异常测试要点
// 不重叠的独立场景，如缺 originalVideoUrl 校验、respond 超期场景）。
//
// 用例与表格行号对应关系见每个 `describe()` 标题前缀 `[3.2-N]`：
//   [3.2-1]  POST /tasks
//   [3.2-2]  GET /tasks
//   [3.2-3]  GET /tasks/:id
//   [3.2-4]  PATCH /tasks/:id
//   [3.2-5]  POST /tasks/:id/dispatch
//   [3.2-6]  POST /tasks/assignments/:id/respond
//   [3.2-7]  POST /tasks/:id/reassign
//   [3.2-8]  PATCH /tasks/:id/progress
//   [3.2-9]  POST /tasks/:id/submit-for-review
//   [3.2-10] POST /tasks/:id/review（T13：双审/项目组长初审+终审两阶段判定完整版）
//   [3.2-11] POST /tasks/:id/cancel
//   [3.2-12] GET /tasks/:id/state-logs
//   [3.2-13] POST /tasks/:id/checklist-items
//   [3.2-14] PATCH /tasks/checklist-items/:id
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { TaskController } from "./task.controller";
import { TaskService } from "./task.service";
import { Task } from "./entities/task.entity";
import { TaskType } from "./entities/task-type.entity";
import { TaskAssignment } from "./entities/task-assignment.entity";
import { TaskStateLog } from "./entities/task-state-log.entity";
import { TaskChecklistItem } from "./entities/task-checklist-item.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot, Weekday } from "../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { AvailabilityOverride } from "../org/timetable/entities/availability-override.entity";
import { FakeTaskDb, makeFakeRepo, makeFakeTaskAssignmentRepo } from "./test-support/fake-task-db";
import { ApprovalRecord } from "../approval/entities/approval-record.entity";
import { ApprovalService } from "../approval/approval.service";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

// fin6 对接：`ApprovalService` 现注入真实 `EscalationService`（48 小时超时
// 升级落库/发通知），本 harness 需装配其完整依赖面（同
// `../notification/notification.spec.ts` 既有 harness 手法）。
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { NotificationRule } from "../notification/entities/notification-rule.entity";
import { NotificationRecord } from "../notification/entities/notification-record.entity";
import { EscalationRecord } from "../notification/entities/escalation-record.entity";
import { EscalationService } from "../notification/escalation/escalation.service";
import { NotificationService } from "../notification/notification.service";
import { notificationDeliveryTestProviders } from "../notification/test-support/notification-delivery-test.providers";
import { RulesEngineService } from "../notification/rules-engine/rules-engine.service";
import { QuietHoursService } from "../notification/quiet-hours/quiet-hours.service";
import { DailyDigestBufferService } from "../notification/quiet-hours/daily-digest-buffer.service";
import { IM_CHANNEL_REGISTRY } from "../notification/channels/im-channel.registry";

const TEST_JWT_SECRET = "task-spec-test-secret-not-for-production-use-32c";
/** `Date.getUTCDay()`（0=周日）与 `TimetableSlot.weekday` 枚举的映射，需与 `task.service.ts` 完全一致 */
const WEEKDAYS: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

// G39：`buildTestHarness()` 每次都 `Test.createTestingModule().compile()` 一个
// 覆盖 §3.2 全部 14 端点的大型 Nest 模块（TaskService/ApprovalService/
// EscalationService/NotificationService 等约 20 个 provider + 12 张 fake
// repo），首个用例要承担该编译的冷启动成本。单独隔离跑该用例观察到约
// 2.6s（含 ts-jest 首次 transpile 本文件的一次性开销），但 2026-07-15/16
// 两晚全量门禁在多 Jest worker 并发抢占 CPU 的真实场景下曾实测触发默认
// 5s 超时（docs14 G39 登记）。此处放宽到 20s（约为隔离基线的 7-8 倍），
// 覆盖并发负载下的合理抖动余量，不改变任何断言语义，仅本文件内生效。
jest.setTimeout(20_000);

interface TestHarness {
  app: INestApplication;
  db: FakeTaskDb;
  jwtService: JwtService;
  approvalService: ApprovalService;
  escalationService: EscalationService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeTaskDb();
  const redis = new RedisMock();

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [TaskController],
    providers: [
      TaskService,
      // T13：`reviewTask()` 依赖真实 `ApprovalService`（非 mock），底层 repo
      // 仍是 fake（同其余各表），与 `approval.spec.ts` 单测互不重复。
      ApprovalService,
      // fin6 对接：`ApprovalService` 构造函数现注入真实 `EscalationService`
      // （48 小时超时升级落库/发通知），本 harness 装配其完整依赖面（同
      // `../notification/notification.spec.ts` 既有 harness 手法），非 mock。
      EscalationService,
      NotificationService,
      ...notificationDeliveryTestProviders(),
      RulesEngineService,
      QuietHoursService,
      DailyDigestBufferService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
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
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  const approvalService = moduleRef.get(ApprovalService);
  const escalationService = moduleRef.get(EscalationService);
  return { app, db, jwtService, approvalService, escalationService };
}

async function issueToken(jwtService: JwtService, memberId: string): Promise<string> {
  return jwtService.signAsync({ sub: memberId }, { jwtid: randomUUID() });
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

function makeRoleAssignment(overrides: Partial<RoleAssignment> = {}): RoleAssignment {
  return {
    id: randomUUID(),
    memberId: overrides.memberId ?? randomUUID(),
    roleType: "project_leader",
    scopeProjectId: null,
    assignedByMemberId: randomUUID(),
    startedAt: new Date(),
    endedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as RoleAssignment;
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
    shootStartAt: new Date("2026-07-06T10:00:00.000Z"),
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
    sourceChannel: "web_manual",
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

function makeTaskAssignment(overrides: Partial<TaskAssignment> = {}): TaskAssignment {
  return {
    id: randomUUID(),
    taskId: overrides.taskId ?? randomUUID(),
    method: "assign_confirm",
    assignedByMemberId: null,
    inviteeMemberId: null,
    claimedByMemberId: null,
    role: "both",
    recommendationReason: null,
    confirmStatus: "awaiting_confirmation",
    declineReason: null,
    isReasonableDecline: null,
    confirmDeadline: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as TaskAssignment;
}

/**
 * T13 新增：`reviewTask()` 的 `getCurrentReviewCycleStartAt()` 依赖
 * `TaskStateLog` 找"本轮最近一次迁入 pending_review 的时间"，部分新增测试
 * 场景需要手工造一条这样的日志（模拟"任务已经提交过一次待审核"的既有事实）。
 */
function makeStateLog(overrides: Partial<TaskStateLog> = {}): TaskStateLog {
  return {
    id: randomUUID(),
    taskId: overrides.taskId ?? randomUUID(),
    fromStatus: "accepted_in_progress",
    toStatus: "pending_review",
    triggeredByMemberId: null,
    triggerSource: "manual_web",
    reason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as TaskStateLog;
}

function baseCreateTaskBody(taskTypeId: string, overrides: Record<string, unknown> = {}) {
  return {
    title: "拍摄活动跟拍",
    taskTypeId,
    shootStartAt: new Date("2026-07-06T10:00:00.000Z").toISOString(),
    shootLocation: "行政楼报告厅",
    deliverableType: "视频",
    deliverableDeadline: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    priority: "medium",
    sourceChannel: "web_manual",
    ...overrides,
  };
}

describe("task 模块（《接口》§3.2 全部 14 端点）", () => {
  let harness: TestHarness;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  // =====================================================================
  // [3.2-1] POST /tasks
  // =====================================================================
  describe("POST /tasks", () => {
    it("[正常] 部长创建任务直接进入 pending_dispatch；干事自建任务同样进入 pending_dispatch 但 requiresApprovalToPublish=true", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      const taskType = makeTaskType();
      harness.db.members.push(deptHead, staff);
      harness.db.taskTypes.push(taskType);

      const dhToken = await issueToken(harness.jwtService, deptHead.id);
      const dhRes = await request(harness.app.getHttpServer())
        .post("/tasks")
        .set("Authorization", `Bearer ${dhToken}`)
        .send(baseCreateTaskBody(taskType.id))
        .expect(201);
      expect(dhRes.body.task.status).toBe("pending_dispatch");
      expect(dhRes.body.task.requiresApprovalToPublish).toBe(false);

      const staffToken = await issueToken(harness.jwtService, staff.id);
      const staffRes = await request(harness.app.getHttpServer())
        .post("/tasks")
        .set("Authorization", `Bearer ${staffToken}`)
        .send(baseCreateTaskBody(taskType.id, { sourceChannel: "staff_self_created" }))
        .expect(201);
      expect(staffRes.body.task.status).toBe("pending_dispatch");
      expect(staffRes.body.task.requiresApprovalToPublish).toBe(true);
    });

    it("[异常] 创意视频缺 originalVideoUrl → VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const creativeType = makeTaskType({
        code: "creative_video",
        requiresOriginalVideoUrl: true,
        deliveryReviewMode: "department_head_and_instructor_dual",
      });
      harness.db.members.push(deptHead);
      harness.db.taskTypes.push(creativeType);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post("/tasks")
        .set("Authorization", `Bearer ${token}`)
        .send(baseCreateTaskBody(creativeType.id));

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
      expect(res.body.error.message).toContain("原视频链接");
    });

    it("[异常] 干事自建任务后尝试直接调用 POST /tasks/:id/dispatch 派发 → BUSINESS_RULE_REJECTED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      const taskType = makeTaskType();
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff, target);
      harness.db.taskTypes.push(taskType);

      const staffToken = await issueToken(harness.jwtService, staff.id);
      const createRes = await request(harness.app.getHttpServer())
        .post("/tasks")
        .set("Authorization", `Bearer ${staffToken}`)
        .send(baseCreateTaskBody(taskType.id, { sourceChannel: "staff_self_created" }))
        .expect(201);
      const taskId = createRes.body.task.id;

      const dhToken = await issueToken(harness.jwtService, deptHead.id);
      const dispatchRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${taskId}/dispatch`)
        .set("Authorization", `Bearer ${dhToken}`)
        .send({ method: "direct_assign", inviteeMemberId: target.id });

      expect(dispatchRes.status).toBe(422);
      expect(dispatchRes.body.error.code).toBe("BUSINESS_RULE_REJECTED");
      expect(dispatchRes.body.error.message).toContain("审批");
    });
  });

  // =====================================================================
  // [3.2-2] GET /tasks
  // =====================================================================
  describe("GET /tasks", () => {
    it("[正常] 干事查询只返回与自己相关的任务（创建/受邀/抢单）", async () => {
      harness = await buildTestHarness();
      const staffCaller = makeMember({ baseRole: "staff" });
      const otherMember = makeMember({ baseRole: "staff" });
      harness.db.members.push(staffCaller, otherMember);

      const ownTask = makeTask({ createdByMemberId: staffCaller.id });
      const invitedTask = makeTask({ createdByMemberId: otherMember.id });
      const unrelatedTask = makeTask({ createdByMemberId: otherMember.id });
      harness.db.tasks.push(ownTask, invitedTask, unrelatedTask);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: invitedTask.id, inviteeMemberId: staffCaller.id }),
      );

      const token = await issueToken(harness.jwtService, staffCaller.id);
      const res = await request(harness.app.getHttpServer())
        .get("/tasks")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      const ids = res.body.data.map((t: { id: string }) => t.id);
      expect(ids).toContain(ownTask.id);
      expect(ids).toContain(invitedTask.id);
      expect(ids).not.toContain(unrelatedTask.id);
    });

    it("[异常] 干事在 query 中传 assigneeId 为他人 ID 试图越权 → 强制忽略仍按 self 过滤，不报错", async () => {
      harness = await buildTestHarness();
      const staffCaller = makeMember({ baseRole: "staff" });
      const otherMember = makeMember({ baseRole: "staff" });
      harness.db.members.push(staffCaller, otherMember);

      const ownTask = makeTask({ createdByMemberId: staffCaller.id });
      const othersTask = makeTask({ createdByMemberId: otherMember.id });
      harness.db.tasks.push(ownTask, othersTask);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: othersTask.id, inviteeMemberId: otherMember.id }),
      );

      const token = await issueToken(harness.jwtService, staffCaller.id);
      const res = await request(harness.app.getHttpServer())
        .get("/tasks")
        .set("Authorization", `Bearer ${token}`)
        .query({ assigneeId: otherMember.id })
        .expect(200);

      const ids = res.body.data.map((t: { id: string }) => t.id);
      expect(ids).toContain(ownTask.id);
      expect(ids).not.toContain(othersTask.id);
    });
  });

  // =====================================================================
  // [3.2-3] GET /tasks/:id
  // =====================================================================
  describe("GET /tasks/:id", () => {
    it("[正常] 相关方（创建人）可查看任务详情", async () => {
      harness = await buildTestHarness();
      const staffCaller = makeMember({ baseRole: "staff" });
      harness.db.members.push(staffCaller);
      const task = makeTask({ createdByMemberId: staffCaller.id });
      harness.db.tasks.push(task);

      const token = await issueToken(harness.jwtService, staffCaller.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/tasks/${task.id}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.task.id).toBe(task.id);
    });

    it("[异常] 干事查询非本人相关任务详情 → 403 FORBIDDEN_VISIBILITY", async () => {
      harness = await buildTestHarness();
      const staffCaller = makeMember({ baseRole: "staff" });
      const other = makeMember({ baseRole: "staff" });
      harness.db.members.push(staffCaller, other);
      const task = makeTask({ createdByMemberId: other.id });
      harness.db.tasks.push(task);

      const token = await issueToken(harness.jwtService, staffCaller.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/tasks/${task.id}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
    });
  });

  // =====================================================================
  // [3.2-4] PATCH /tasks/:id
  // =====================================================================
  describe("PATCH /tasks/:id", () => {
    it("[正常] 待派发状态下修改截止时间成功", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const task = makeTask({ createdByMemberId: deptHead.id, status: "pending_dispatch" });
      harness.db.tasks.push(task);

      const newDeadline = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/tasks/${task.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliverableDeadline: newDeadline })
        .expect(200);

      expect(new Date(res.body.task.deliverableDeadline).toISOString()).toBe(newDeadline);
    });

    it("[异常] 已进入 accepted_in_progress 后修改 requiredHeadcount → 409 STATE_TRANSITION_ILLEGAL", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const task = makeTask({
        createdByMemberId: deptHead.id,
        status: "accepted_in_progress",
        requiredHeadcount: 1,
      });
      harness.db.tasks.push(task);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/tasks/${task.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ requiredHeadcount: 3 });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });
  });

  // =====================================================================
  // [3.2-5] POST /tasks/:id/dispatch
  // =====================================================================
  describe("POST /tasks/:id/dispatch", () => {
    it("[正常] 三种派发方式：direct_assign 直达 accepted_in_progress（G4 修复，PRD §4.2.4“负责人点名派发无需对方确认”），square_claim/assign_confirm 仍停在 dispatched_pending_accept 等待接受", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const targetA = makeMember({ baseRole: "staff" });
      const targetC = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, targetA, targetC);
      const taskType = makeTaskType();
      harness.db.taskTypes.push(taskType);

      const taskDirect = makeTask({ createdByMemberId: deptHead.id });
      const taskSquare = makeTask({ createdByMemberId: deptHead.id });
      const taskConfirm = makeTask({ createdByMemberId: deptHead.id });
      harness.db.tasks.push(taskDirect, taskSquare, taskConfirm);

      const token = await issueToken(harness.jwtService, deptHead.id);

      // G4：direct_assign 派发即自动进入 accepted_in_progress（无需二次
      // respondAssignment()），assignment 落地即 confirmed。
      const directRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${taskDirect.id}/dispatch`)
        .set("Authorization", `Bearer ${token}`)
        .send({ method: "direct_assign", inviteeMemberId: targetA.id })
        .expect(201);
      expect(directRes.body.task.status).toBe("accepted_in_progress");
      expect(directRes.body.assignment.confirmStatus).toBe("confirmed");

      // 硬约束：square_claim/assign_confirm 两类"邀请"路径的接受逻辑一字不改
      // ——派发后仍停在 dispatched_pending_accept，等待 respondAssignment()/
      // claimSquareAssignment() 才能推进（下方两条断言即"邀请路径回归不变
      // 证明"的一部分，交付报告逐条列出）。
      const squareRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${taskSquare.id}/dispatch`)
        .set("Authorization", `Bearer ${token}`)
        .send({ method: "square_claim" })
        .expect(201);
      expect(squareRes.body.task.status).toBe("dispatched_pending_accept");
      expect(squareRes.body.assignment.confirmStatus).toBe("awaiting_confirmation");

      const confirmRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${taskConfirm.id}/dispatch`)
        .set("Authorization", `Bearer ${token}`)
        .send({ method: "assign_confirm", inviteeMemberId: targetC.id })
        .expect(201);
      expect(confirmRes.body.task.status).toBe("dispatched_pending_accept");
      expect(confirmRes.body.assignment.confirmStatus).toBe("awaiting_confirmation");
      expect(confirmRes.body.assignment.confirmDeadline).not.toBeNull();
    });

    // -----------------------------------------------------------------
    // G4 核心 blocker 回归（《任务卡》C-2 验收①）：direct_assign 派发后
    // 可直达 submit-for-review 全链路——修复前 direct_assign 会永久卡在
    // dispatched_pending_accept，被指派人无法调用 submit-for-review
    // （持有人判定 getConfirmedHolderIds() 虽然认可其 confirmed 状态，
    // submitForReview() 本身对 task.status 无守卫，但产品语义上"接受中"
    // 阶段不应允许提交交付物；真正的验证点是 Task.status 本身能否推进），
    // 本用例覆盖 dispatch(direct_assign) -> submit-for-review 完整两步。
    // -----------------------------------------------------------------
    it("[正常，G4 回归] direct_assign 派发后任务直接进入 accepted_in_progress，被指派人可立即 submit-for-review 全链路走通", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, target);
      const taskType = makeTaskType();
      harness.db.taskTypes.push(taskType);
      const task = makeTask({ createdByMemberId: deptHead.id });
      harness.db.tasks.push(task);

      const dhToken = await issueToken(harness.jwtService, deptHead.id);
      const dispatchRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/dispatch`)
        .set("Authorization", `Bearer ${dhToken}`)
        .send({ method: "direct_assign", inviteeMemberId: target.id })
        .expect(201);
      expect(dispatchRes.body.task.status).toBe("accepted_in_progress");

      const targetToken = await issueToken(harness.jwtService, target.id);
      const submitRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/submit-for-review`)
        .set("Authorization", `Bearer ${targetToken}`)
        .send({ deliverableUrl: "https://pan.example.com/f/direct-assign-e2e" })
        .expect(201);

      expect(submitRes.body.task.status).toBe("pending_review");
      expect(submitRes.body.task.cloudDriveLink).toBe(
        "https://pan.example.com/f/direct-assign-e2e",
      );
    });

    it("[异常] 目标成员当前时段与已确认课表冲突 → RESOURCE_CONFLICT", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, target);
      const taskType = makeTaskType();
      harness.db.taskTypes.push(taskType);

      const shootStartAt = new Date("2026-07-06T10:00:00.000Z");
      const task = makeTask({ createdByMemberId: deptHead.id, shootStartAt });
      harness.db.tasks.push(task);

      const submission = {
        id: randomUUID(),
        memberId: target.id,
        submitChannel: "dept_head_fill",
        submittedByMemberId: deptHead.id,
        rawImageAttachment: null,
        ocrRawResult: null,
        confirmStatus: "confirmed",
        confirmedByMemberId: target.id,
        confirmedAt: new Date(),
        correctionNote: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TimetableSubmission;
      harness.db.timetableSubmissions.push(submission);
      harness.db.timetableSlots.push({
        id: randomUUID(),
        memberId: target.id,
        submissionId: submission.id,
        weekday: WEEKDAYS[shootStartAt.getUTCDay()],
        startHour: shootStartAt.getUTCHours(),
        endHour: shootStartAt.getUTCHours() + 1,
        busyType: "class",
        label: "冲突课程",
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TimetableSlot);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/dispatch`)
        .set("Authorization", `Bearer ${token}`)
        .send({ method: "assign_confirm", inviteeMemberId: target.id });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("RESOURCE_CONFLICT");
    });
  });

  // =====================================================================
  // [3.2-6] POST /tasks/assignments/:id/respond
  // =====================================================================
  describe("POST /tasks/assignments/:id/respond", () => {
    it("[正常] 受邀人接受后任务进入 accepted_in_progress；另一受邀人拒绝并说明理由后任务进入 rejected", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const inviteeAccept = makeMember({ baseRole: "staff" });
      const inviteeDecline = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, inviteeAccept, inviteeDecline);

      const taskAccept = makeTask({
        createdByMemberId: deptHead.id,
        status: "dispatched_pending_accept",
      });
      const taskDecline = makeTask({
        createdByMemberId: deptHead.id,
        status: "dispatched_pending_accept",
      });
      harness.db.tasks.push(taskAccept, taskDecline);
      const assignmentAccept = makeTaskAssignment({
        taskId: taskAccept.id,
        method: "assign_confirm",
        assignedByMemberId: deptHead.id,
        inviteeMemberId: inviteeAccept.id,
        confirmStatus: "awaiting_confirmation",
        confirmDeadline: new Date(Date.now() + 60 * 60 * 1000),
      });
      const assignmentDecline = makeTaskAssignment({
        taskId: taskDecline.id,
        method: "assign_confirm",
        assignedByMemberId: deptHead.id,
        inviteeMemberId: inviteeDecline.id,
        confirmStatus: "awaiting_confirmation",
        confirmDeadline: new Date(Date.now() + 60 * 60 * 1000),
      });
      harness.db.taskAssignments.push(assignmentAccept, assignmentDecline);

      const acceptToken = await issueToken(harness.jwtService, inviteeAccept.id);
      const acceptRes = await request(harness.app.getHttpServer())
        .post(`/tasks/assignments/${assignmentAccept.id}/respond`)
        .set("Authorization", `Bearer ${acceptToken}`)
        .send({ decision: "accept" })
        .expect(201);
      expect(acceptRes.body.task.status).toBe("accepted_in_progress");
      expect(acceptRes.body.assignment.confirmStatus).toBe("confirmed");

      const declineToken = await issueToken(harness.jwtService, inviteeDecline.id);
      const declineRes = await request(harness.app.getHttpServer())
        .post(`/tasks/assignments/${assignmentDecline.id}/respond`)
        .set("Authorization", `Bearer ${declineToken}`)
        .send({ decision: "decline", declineReason: "本周有课冲突" })
        .expect(201);
      expect(declineRes.body.task.status).toBe("rejected");
      expect(declineRes.body.assignment.confirmStatus).toBe("declined");
      expect(declineRes.body.assignment.declineReason).toBe("本周有课冲突");
    });

    it("[异常] 非受邀人调用 → FORBIDDEN_ROLE；超过 confirmDeadline 后仍尝试响应 → STATE_TRANSITION_ILLEGAL", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const invitee = makeMember({ baseRole: "staff" });
      const stranger = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, invitee, stranger);

      const task = makeTask({ createdByMemberId: deptHead.id, status: "dispatched_pending_accept" });
      harness.db.tasks.push(task);
      const assignment = makeTaskAssignment({
        taskId: task.id,
        method: "assign_confirm",
        assignedByMemberId: deptHead.id,
        inviteeMemberId: invitee.id,
        confirmStatus: "awaiting_confirmation",
        confirmDeadline: new Date(Date.now() - 60 * 60 * 1000), // 已过期
      });
      harness.db.taskAssignments.push(assignment);

      const strangerToken = await issueToken(harness.jwtService, stranger.id);
      const strangerRes = await request(harness.app.getHttpServer())
        .post(`/tasks/assignments/${assignment.id}/respond`)
        .set("Authorization", `Bearer ${strangerToken}`)
        .send({ decision: "accept" });
      expect(strangerRes.status).toBe(403);
      expect(strangerRes.body.error.code).toBe("FORBIDDEN_ROLE");

      const inviteeToken = await issueToken(harness.jwtService, invitee.id);
      const expiredRes = await request(harness.app.getHttpServer())
        .post(`/tasks/assignments/${assignment.id}/respond`)
        .set("Authorization", `Bearer ${inviteeToken}`)
        .send({ decision: "accept" });
      expect(expiredRes.status).toBe(409);
      expect(expiredRes.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });

    // ---------------------------------------------------------------------
    // square_claim（任务广场认领）—— 返修 T12 必修1：审计发现修复前
    // respondAssignment() 硬性要求 inviteeMemberId===callerId，但
    // square_claim 创建的 assignment 该字段恒为 null，广场任务无人能抢。
    // ---------------------------------------------------------------------
    it("[正常][返修] square_claim 任务广场认领成功——任意符合条件成员可认领（PRD §4.2.4）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const claimer = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, claimer);

      const task = makeTask({ createdByMemberId: deptHead.id, status: "dispatched_pending_accept" });
      harness.db.tasks.push(task);
      const assignment = makeTaskAssignment({
        taskId: task.id,
        method: "square_claim",
        assignedByMemberId: null,
        inviteeMemberId: null,
        claimedByMemberId: null,
        confirmStatus: "awaiting_confirmation",
      });
      harness.db.taskAssignments.push(assignment);

      const token = await issueToken(harness.jwtService, claimer.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/assignments/${assignment.id}/respond`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "accept" })
        .expect(201);

      expect(res.body.task.status).toBe("accepted_in_progress");
      expect(res.body.assignment.claimedByMemberId).toBe(claimer.id);
      expect(res.body.assignment.confirmStatus).toBe("confirmed");
    });

    it("[异常][返修] square_claim 二次认领同一 assignment → RESOURCE_CONFLICT（先到先得，原子性）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const claimerA = makeMember({ baseRole: "staff" });
      const claimerB = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, claimerA, claimerB);

      const task = makeTask({ createdByMemberId: deptHead.id, status: "dispatched_pending_accept" });
      harness.db.tasks.push(task);
      const assignment = makeTaskAssignment({
        taskId: task.id,
        method: "square_claim",
        assignedByMemberId: null,
        inviteeMemberId: null,
        claimedByMemberId: null,
        confirmStatus: "awaiting_confirmation",
      });
      harness.db.taskAssignments.push(assignment);

      const tokenA = await issueToken(harness.jwtService, claimerA.id);
      const tokenB = await issueToken(harness.jwtService, claimerB.id);
      const makeClaimRequest = (token: string) =>
        request(harness.app.getHttpServer())
          .post(`/tasks/assignments/${assignment.id}/respond`)
          .set("Authorization", `Bearer ${token}`)
          .send({ decision: "accept" });

      const [resA, resB] = await Promise.all([makeClaimRequest(tokenA), makeClaimRequest(tokenB)]);

      const statuses = [resA.status, resB.status].sort();
      expect(statuses).toEqual([201, 409]);
      const successCount = [resA, resB].filter((r) => r.status === 201).length;
      expect(successCount).toBe(1); // 判据：并发二抢不得两次都成功

      const conflictRes = [resA, resB].find((r) => r.status === 409);
      expect(conflictRes?.body.error.code).toBe("RESOURCE_CONFLICT");
    });

    it("[异常][返修] 不符合条件成员（当前时段与已确认课表冲突）认领 → BUSINESS_RULE_REJECTED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const claimer = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, claimer);

      const shootStartAt = new Date("2026-07-06T10:00:00.000Z");
      const task = makeTask({
        createdByMemberId: deptHead.id,
        status: "dispatched_pending_accept",
        shootStartAt,
      });
      harness.db.tasks.push(task);
      const assignment = makeTaskAssignment({
        taskId: task.id,
        method: "square_claim",
        assignedByMemberId: null,
        inviteeMemberId: null,
        claimedByMemberId: null,
        confirmStatus: "awaiting_confirmation",
      });
      harness.db.taskAssignments.push(assignment);

      const submission = {
        id: randomUUID(),
        memberId: claimer.id,
        submitChannel: "dept_head_fill",
        submittedByMemberId: deptHead.id,
        rawImageAttachment: null,
        ocrRawResult: null,
        confirmStatus: "confirmed",
        confirmedByMemberId: claimer.id,
        confirmedAt: new Date(),
        correctionNote: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TimetableSubmission;
      harness.db.timetableSubmissions.push(submission);
      harness.db.timetableSlots.push({
        id: randomUUID(),
        memberId: claimer.id,
        submissionId: submission.id,
        weekday: WEEKDAYS[shootStartAt.getUTCDay()],
        startHour: shootStartAt.getUTCHours(),
        endHour: shootStartAt.getUTCHours() + 1,
        busyType: "class",
        label: "冲突课程",
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TimetableSlot);

      const token = await issueToken(harness.jwtService, claimer.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/assignments/${assignment.id}/respond`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "accept" });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("BUSINESS_RULE_REJECTED");
    });
  });

  // =====================================================================
  // [3.2-7] POST /tasks/:id/reassign
  // =====================================================================
  describe("POST /tasks/:id/reassign", () => {
    it("[正常] 改派成功，写入 TaskStateLog", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const newAssignee = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, newAssignee);
      const task = makeTask({ createdByMemberId: deptHead.id, status: "accepted_in_progress" });
      harness.db.tasks.push(task);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/reassign`)
        .set("Authorization", `Bearer ${token}`)
        .send({ newAssigneeMemberId: newAssignee.id, reason: "原接手人临时请假" })
        .expect(201);

      expect(res.body.task.status).toBe("reassigned");
      const logs = harness.db.taskStateLogs.filter((l) => l.taskId === task.id);
      expect(logs.some((l) => l.toStatus === "reassigned")).toBe(true);
    });

    it("[异常] 目标成员同时段已在其他冲突任务 → RESOURCE_CONFLICT", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const busyMember = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, busyMember);

      const shootStartAt = new Date("2026-07-08T09:00:00.000Z");
      const otherTask = makeTask({
        createdByMemberId: deptHead.id,
        status: "accepted_in_progress",
        shootStartAt,
      });
      const task = makeTask({
        createdByMemberId: deptHead.id,
        status: "accepted_in_progress",
        shootStartAt,
      });
      harness.db.tasks.push(otherTask, task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({
          taskId: otherTask.id,
          inviteeMemberId: busyMember.id,
          confirmStatus: "confirmed",
        }),
      );

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/reassign`)
        .set("Authorization", `Bearer ${token}`)
        .send({ newAssigneeMemberId: busyMember.id, reason: "尝试改派" });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("RESOURCE_CONFLICT");
    });

    it("[异常] 对已 completed 的任务改派 → 409", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const newAssignee = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, newAssignee);
      const task = makeTask({ createdByMemberId: deptHead.id, status: "completed" });
      harness.db.tasks.push(task);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/reassign`)
        .set("Authorization", `Bearer ${token}`)
        .send({ newAssigneeMemberId: newAssignee.id, reason: "尝试改派" });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });
  });

  // =====================================================================
  // [3.2-8] PATCH /tasks/:id/progress
  // =====================================================================
  describe("PATCH /tasks/:id/progress", () => {
    it("[正常] 当前持有人推进进度成功（跳阶段直接到 delivery 也允许）", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      harness.db.members.push(holder);
      const task = makeTask({ createdByMemberId: holder.id, status: "accepted_in_progress" });
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const token = await issueToken(harness.jwtService, holder.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/tasks/${task.id}/progress`)
        .set("Authorization", `Bearer ${token}`)
        .send({ progressStage: "delivery" })
        .expect(200);

      expect(res.body.task.progressStage).toBe("delivery");
      expect(res.body.task.status).toBe("accepted_in_progress"); // 红线：进度与状态机独立，不联动
    });

    it("[异常] 非当前持有人尝试更新进度 → FORBIDDEN_ROLE", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      const stranger = makeMember({ baseRole: "staff" });
      harness.db.members.push(holder, stranger);
      const task = makeTask({ createdByMemberId: holder.id, status: "accepted_in_progress" });
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const token = await issueToken(harness.jwtService, stranger.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/tasks/${task.id}/progress`)
        .set("Authorization", `Bearer ${token}`)
        .send({ progressStage: "shooting" });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
    });

    it("[返修][必修2] 跳阶段（非相邻推进）留痕供复核；相邻推进不产生冗余日志", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      harness.db.members.push(holder);

      // 子场景 A：pre_communication 直接跳 delivery（非相邻推进）——
      // 《接口》§3.2 本行判据要求"记录跳跃日志供复核"。
      const skipTask = makeTask({
        createdByMemberId: holder.id,
        status: "accepted_in_progress",
        progressStage: "pre_communication",
      });
      harness.db.tasks.push(skipTask);
      harness.db.taskAssignments.push(
        makeTaskAssignment({
          taskId: skipTask.id,
          inviteeMemberId: holder.id,
          confirmStatus: "confirmed",
        }),
      );

      const token = await issueToken(harness.jwtService, holder.id);
      await request(harness.app.getHttpServer())
        .patch(`/tasks/${skipTask.id}/progress`)
        .set("Authorization", `Bearer ${token}`)
        .send({ progressStage: "delivery" })
        .expect(200);

      const skipLogs = harness.db.taskStateLogs.filter((l) => l.taskId === skipTask.id);
      expect(skipLogs).toHaveLength(1);
      expect(skipLogs[0]?.fromStatus).toBe("accepted_in_progress");
      expect(skipLogs[0]?.toStatus).toBe("accepted_in_progress"); // 红线：不发明新状态，status 不变
      expect(skipLogs[0]?.reason).toContain("pre_communication");
      expect(skipLogs[0]?.reason).toContain("delivery");

      // 子场景 B：pre_communication -> shooting（相邻推进）——不应产生冗余日志。
      const adjacentTask = makeTask({
        createdByMemberId: holder.id,
        status: "accepted_in_progress",
        progressStage: "pre_communication",
      });
      harness.db.tasks.push(adjacentTask);
      harness.db.taskAssignments.push(
        makeTaskAssignment({
          taskId: adjacentTask.id,
          inviteeMemberId: holder.id,
          confirmStatus: "confirmed",
        }),
      );

      await request(harness.app.getHttpServer())
        .patch(`/tasks/${adjacentTask.id}/progress`)
        .set("Authorization", `Bearer ${token}`)
        .send({ progressStage: "shooting" })
        .expect(200);

      const adjacentLogs = harness.db.taskStateLogs.filter((l) => l.taskId === adjacentTask.id);
      expect(adjacentLogs).toHaveLength(0);
    });
  });

  // =====================================================================
  // [3.2-9] POST /tasks/:id/submit-for-review
  // =====================================================================
  describe("POST /tasks/:id/submit-for-review", () => {
    it("[正常] 提交后进入 pending_review", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      harness.db.members.push(holder);
      const task = makeTask({ createdByMemberId: holder.id, status: "accepted_in_progress" });
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const token = await issueToken(harness.jwtService, holder.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/submit-for-review`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliverableUrl: "https://pan.example.com/f/abc123" })
        .expect(201);

      expect(res.body.task.status).toBe("pending_review");
      expect(res.body.task.cloudDriveLink).toBe("https://pan.example.com/f/abc123");
    });

    it("[异常] 必填交付链接缺失 → VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      harness.db.members.push(holder);
      const task = makeTask({ createdByMemberId: holder.id, status: "accepted_in_progress" });
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const token = await issueToken(harness.jwtService, holder.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/submit-for-review`)
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });

  // =====================================================================
  // [3.2-10] POST /tasks/:id/review
  // =====================================================================
  describe("POST /tasks/:id/review", () => {
    it("[正常] 公差任务部长单审通过成功进入 completed；要求返工时 reworkCount+1 且来源标记非空", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const toleranceType = makeTaskType();
      harness.db.taskTypes.push(toleranceType);

      const approveTask = makeTask({
        createdByMemberId: deptHead.id,
        taskTypeId: toleranceType.id,
        status: "pending_review",
      });
      const reworkTask = makeTask({
        createdByMemberId: deptHead.id,
        taskTypeId: toleranceType.id,
        status: "pending_review",
      });
      harness.db.tasks.push(approveTask, reworkTask);

      const token = await issueToken(harness.jwtService, deptHead.id);

      const approveRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${approveTask.id}/review`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" })
        .expect(201);
      expect(approveRes.body.task.status).toBe("completed");

      const reworkRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${reworkTask.id}/review`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "rework_required", comment: "画面构图需调整" })
        .expect(201);
      expect(reworkRes.body.task.status).toBe("reworking");
      expect(reworkRes.body.task.reworkCount).toBe(1);
      expect(reworkRes.body.task.currentReworkSourceApprovalId).not.toBeNull();
    });

    // ---------------------------------------------------------------------
    // T13 回填：项目内任务"组长初审 -> 部长/指导老师终审"两阶段判定。
    // 原 T12 桩测试（"项目组长尝试跳过初审直接终审 → 403"）测的是 T12 桩
    // 实现本身（当时任一 +PL-only 调用者一律 403，见 T12 交付报告/代码头部
    // 注释：当时 ApprovalRecord 尚未建成，T13 落地后需回填真正的两阶段
    // 判定——桩行为本身就是本卡要求替换的对象，故按
    // 《任务卡》T13 与用户任务指令"task.service.ts 的 reviewTask 对 +PL
    // 初审 403 的桩也按 §13 两阶段判定回填"明文授权重写为下列真实场景，
    // 断言强度不低于原桩（原桩只验证"被拒绝"，新场景额外验证"合法初审
    // 成功+正确越权路径仍被拒绝+完整两阶段流程"，覆盖范围更广）。
    // ---------------------------------------------------------------------
    it("[正常] 项目内任务：项目组长初审通过只写 ApprovalRecord，Task.status 原地保持 pending_review（trap-4）", async () => {
      harness = await buildTestHarness();
      const projectId = randomUUID();
      const projectLeader = makeMember({ baseRole: "staff" });
      harness.db.members.push(projectLeader);
      harness.db.roleAssignments.push(
        makeRoleAssignment({
          memberId: projectLeader.id,
          roleType: "project_leader",
          scopeProjectId: projectId,
        }),
      );
      const toleranceType = makeTaskType();
      harness.db.taskTypes.push(toleranceType);
      const task = makeTask({
        createdByMemberId: projectLeader.id,
        taskTypeId: toleranceType.id,
        projectId,
        status: "pending_review",
      });
      harness.db.tasks.push(task);
      harness.db.taskStateLogs.push(
        makeStateLog({ taskId: task.id, triggeredByMemberId: projectLeader.id }),
      );

      const token = await issueToken(harness.jwtService, projectLeader.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" })
        .expect(201);

      expect(res.body.task.status).toBe("pending_review");
      expect(res.body.approval.reviewRound).toBe("initial_by_project_leader");
      expect(res.body.approval.decision).toBe("approved");
      expect(
        harness.db.approvalRecords.some(
          (r) => r.subjectId === task.id && r.reviewRound === "initial_by_project_leader",
        ),
      ).toBe(true);
    });

    it("[异常] 非本组项目组长（+PL 但未领导该项目）尝试初审 → 403", async () => {
      harness = await buildTestHarness();
      const projectId = randomUUID();
      const otherProjectId = randomUUID();
      const outsiderLeader = makeMember({ baseRole: "staff" });
      harness.db.members.push(outsiderLeader);
      harness.db.roleAssignments.push(
        makeRoleAssignment({
          memberId: outsiderLeader.id,
          roleType: "project_leader",
          scopeProjectId: otherProjectId,
        }),
      );
      const toleranceType = makeTaskType();
      harness.db.taskTypes.push(toleranceType);
      const task = makeTask({
        createdByMemberId: outsiderLeader.id,
        taskTypeId: toleranceType.id,
        projectId,
        status: "pending_review",
      });
      harness.db.tasks.push(task);

      const token = await issueToken(harness.jwtService, outsiderLeader.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
    });

    it("[正常+异常] 项目内任务：部长在组长初审之前终审 → 越级终审被拒绝；组长初审后部长终审成功转 completed", async () => {
      harness = await buildTestHarness();
      const projectId = randomUUID();
      const deptHead = makeMember({ baseRole: "department_head" });
      const projectLeader = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, projectLeader);
      harness.db.roleAssignments.push(
        makeRoleAssignment({
          memberId: projectLeader.id,
          roleType: "project_leader",
          scopeProjectId: projectId,
        }),
      );
      const toleranceType = makeTaskType();
      harness.db.taskTypes.push(toleranceType);
      const task = makeTask({
        createdByMemberId: projectLeader.id,
        taskTypeId: toleranceType.id,
        projectId,
        status: "pending_review",
      });
      harness.db.tasks.push(task);

      const deptHeadToken = await issueToken(harness.jwtService, deptHead.id);
      const skipInitialRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${deptHeadToken}`)
        .send({ decision: "approved" });
      expect(skipInitialRes.status).toBe(422);
      expect(skipInitialRes.body.error.code).toBe("BUSINESS_RULE_REJECTED");

      const plToken = await issueToken(harness.jwtService, projectLeader.id);
      await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${plToken}`)
        .send({ decision: "approved" })
        .expect(201);

      const finalRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${deptHeadToken}`)
        .send({ decision: "approved" })
        .expect(201);
      expect(finalRes.body.task.status).toBe("completed");
    });

    // ---------------------------------------------------------------------
    // T13 回填：创意视频双审（原 T12 桩测试"未双审齐全 → 422"测的是桩
    // 实现本身，见代码头部注释：卡片 661 行明文授权的 SKIP 场景下，本桩
    // 实现对单次通过一律拒绝直接完成——按《数据模型》§13.1.1 判据
    // "仅部长通过、指导老师未审时 Task.status 仍为 pending_review（不得
    // 误判 completed）"，正确行为是 201 成功但不完成，而非 422 拒绝，故重写；
    // 同时消除 T12 STOP 点授权的 `it.skip`，回填为下列 4 个真实场景，与
    // SKIP 用例头部注释登记的"意图断言"逐条对应）。
    // ---------------------------------------------------------------------
    it("[正常] 创意视频双审：部长 + 指导老师都通过后进入 completed", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const instructor = makeMember({ baseRole: "instructor" });
      harness.db.members.push(deptHead, instructor);
      const creativeType = makeTaskType({
        code: "creative_video",
        requiresOriginalVideoUrl: true,
        deliveryReviewMode: "department_head_and_instructor_dual",
      });
      harness.db.taskTypes.push(creativeType);
      const task = makeTask({
        createdByMemberId: deptHead.id,
        taskTypeId: creativeType.id,
        status: "pending_review",
        originalVideoUrl: "https://douyin.example.com/v/123",
      });
      harness.db.tasks.push(task);

      const deptHeadToken = await issueToken(harness.jwtService, deptHead.id);
      const firstRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${deptHeadToken}`)
        .send({ decision: "approved" })
        .expect(201);
      expect(firstRes.body.task.status).toBe("pending_review");
      expect(firstRes.body.approval.reviewRound).toBe("final_by_department_head");

      const instructorToken = await issueToken(harness.jwtService, instructor.id);
      const secondRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${instructorToken}`)
        .send({ decision: "approved" })
        .expect(201);
      expect(secondRes.body.task.status).toBe("completed");
      expect(secondRes.body.approval.reviewRound).toBe("final_by_instructor_or_chair_deputy");
      expect(secondRes.body.approval.isChairDeputyForInstructor).toBe(false);
    });

    it("[正常] 创意视频双审：仅部长通过、指导老师未审时 Task.status 仍为 pending_review（不得误判 completed）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const creativeType = makeTaskType({
        code: "creative_video",
        requiresOriginalVideoUrl: true,
        deliveryReviewMode: "department_head_and_instructor_dual",
      });
      harness.db.taskTypes.push(creativeType);
      const task = makeTask({
        createdByMemberId: deptHead.id,
        taskTypeId: creativeType.id,
        status: "pending_review",
        originalVideoUrl: "https://douyin.example.com/v/123",
      });
      harness.db.tasks.push(task);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" })
        .expect(201);

      expect(res.body.task.status).toBe("pending_review");

      const stillPending = await request(harness.app.getHttpServer())
        .get(`/tasks/${task.id}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      expect(stillPending.body.task.status).toBe("pending_review");
    });

    it("[正常] 创意视频双审：指导老师不可用时主席代审，isChairDeputyForInstructor=true 且计入双审齐全", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const chair = makeMember({ baseRole: "chair" });
      harness.db.members.push(deptHead, chair);
      const creativeType = makeTaskType({
        code: "creative_video",
        requiresOriginalVideoUrl: true,
        deliveryReviewMode: "department_head_and_instructor_dual",
      });
      harness.db.taskTypes.push(creativeType);
      const task = makeTask({
        createdByMemberId: deptHead.id,
        taskTypeId: creativeType.id,
        status: "pending_review",
        originalVideoUrl: "https://douyin.example.com/v/123",
      });
      harness.db.tasks.push(task);

      const deptHeadToken = await issueToken(harness.jwtService, deptHead.id);
      await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${deptHeadToken}`)
        .send({ decision: "approved" })
        .expect(201);

      const chairToken = await issueToken(harness.jwtService, chair.id);
      const chairRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${chairToken}`)
        .send({ decision: "approved" })
        .expect(201);

      expect(chairRes.body.task.status).toBe("completed");
      expect(chairRes.body.approval.reviewRound).toBe("final_by_instructor_or_chair_deputy");
      expect(chairRes.body.approval.isChairDeputyForInstructor).toBe(true);
    });

    it("[正常] 48 小时超时升级：双审未齐全且进入 pending_review 超 48 小时时系统真实写入 EscalationRecord 并派发通知（fin6 对接，非仅返回 ApprovalEscalationEvent）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const chair = makeMember({ baseRole: "chair" });
      harness.db.members.push(deptHead, chair);
      const creativeType = makeTaskType({
        code: "creative_video",
        requiresOriginalVideoUrl: true,
        deliveryReviewMode: "department_head_and_instructor_dual",
      });
      harness.db.taskTypes.push(creativeType);
      const task = makeTask({
        createdByMemberId: deptHead.id,
        taskTypeId: creativeType.id,
        status: "pending_review",
        originalVideoUrl: "https://douyin.example.com/v/123",
      });
      harness.db.tasks.push(task);
      // `EscalationService.checkAndEscalate()` 经 `NotificationService.notify()`
      // 派发升级通知，`creative_video_dual_review_timeout` 复用
      // `task_review` 触发事件（见 `escalation.service.ts`
      // `ESCALATION_TRIGGER_EVENT_MAP`），需要对应规则已配置。
      harness.db.notificationRules.push({
        id: randomUUID(),
        triggerEvent: "task_review",
        recipientRoleScope: ["assignee"],
        channelsInOrder: ["in_app"],
        quietHoursRespected: true,
        aggregationMode: "realtime",
        createdAt: new Date(),
        updatedAt: new Date(),
      } as never);

      const token = await issueToken(harness.jwtService, deptHead.id);
      // 仅部长通过，指导老师 49 小时仍未审——超过 PRD §4.2.1/§4.2.10 规定的
      // 48 小时阈值。
      await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" })
        .expect(201);

      const now = new Date();
      const enteredPendingReviewAt = new Date(now.getTime() - 49 * 60 * 60 * 1000);
      const events = await harness.approvalService.scanOverdueCreativeVideoReviews(
        [{ taskId: task.id, enteredPendingReviewAt, escalatedToMemberId: chair.id }],
        now,
      );

      expect(events).toHaveLength(1);
      expect(events[0]?.taskId).toBe(task.id);
      expect(events[0]?.missingReviewRounds).toEqual(["final_by_instructor_or_chair_deputy"]);
      expect(events[0]?.hoursOverdue).toBeGreaterThanOrEqual(48);

      // fin6 对接锚定断言：不是仅日志/仅内存事件——真实 EscalationRecord 落库。
      const persisted = harness.db.escalationRecords.find((r) => r.sourceTaskId === task.id);
      expect(persisted).toBeDefined();
      expect(persisted?.sourceType).toBe("creative_video_dual_review_timeout");
      expect(persisted?.escalatedToMemberId).toBe(chair.id);
      expect(persisted?.thresholdHours).toBe(48);

      // 幂等：对同一超时任务再扫描一次不重复生成记录（同 `checkAndEscalate()` 既有约定）。
      await harness.approvalService.scanOverdueCreativeVideoReviews(
        [{ taskId: task.id, enteredPendingReviewAt, escalatedToMemberId: chair.id }],
        now,
      );
      expect(
        harness.db.escalationRecords.filter((r) => r.sourceTaskId === task.id),
      ).toHaveLength(1);
    });

    // -----------------------------------------------------------------------
    // MT-T13a（登记于《00-总纲》T13 行"审计非阻塞发现"）：`since` 窗口收窄
    // 边界测试——同一任务两轮 pending_review，上一轮遗留的陈旧
    // `ApprovalRecord` 不得被本轮 `getCurrentReviewCycleStartAt()` 收窄后的
    // 查询误判为"本轮已审"。场景：创意视频双审任务第一轮仅部长通过、指导
        // 老师要求返工（`rework_required` → `reworking`），返工重新提交后进入
    // 第二轮 `pending_review`；第二轮只有指导老师审批通过，部长尚未在本轮
    // 重新审批——若 `since` 未生效，第一轮遗留的部长 `approved` 记录会被
    // 误判为"本轮部长已审"，导致双审"提前"齐全、`Task.status` 被错误推进
    // 到 `completed`（红线）。正确实现下断言 `Task.status` 仍停留在
    // `pending_review`。
    // -----------------------------------------------------------------------
    it("[正常] since 窗口收窄边界：返工重提后新一轮 pending_review 不把上一轮陈旧 ApprovalRecord 误判为本轮已审", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const instructor = makeMember({ baseRole: "instructor" });
      const holder = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, instructor, holder);
      const creativeType = makeTaskType({
        code: "creative_video",
        requiresOriginalVideoUrl: true,
        deliveryReviewMode: "department_head_and_instructor_dual",
      });
      harness.db.taskTypes.push(creativeType);
      const task = makeTask({
        createdByMemberId: holder.id,
        taskTypeId: creativeType.id,
        status: "pending_review",
        originalVideoUrl: "https://douyin.example.com/v/456",
      });
      harness.db.tasks.push(task);
      // 第一轮 pending_review 起点日志（`getCurrentReviewCycleStartAt()` 判据）。
      harness.db.taskStateLogs.push(
        makeStateLog({
          taskId: task.id,
          fromStatus: "accepted_in_progress",
          toStatus: "pending_review",
          createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
        }),
      );
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const deptHeadToken = await issueToken(harness.jwtService, deptHead.id);
      const instructorToken = await issueToken(harness.jwtService, instructor.id);
      const holderToken = await issueToken(harness.jwtService, holder.id);

      // 第一轮：部长通过（陈旧记录，将在返工重提后"过期"）。
      await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${deptHeadToken}`)
        .send({ decision: "approved" })
        .expect(201);

      // 第一轮：指导老师要求返工 → reworking（写入 currentReworkSourceApprovalId）。
      const reworkRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${instructorToken}`)
        .send({ decision: "rework_required", comment: "画面构图需调整，重新剪辑" })
        .expect(201);
      expect(reworkRes.body.task.status).toBe("reworking");

      // 返工重新提交 → 第二轮 pending_review（新的 cycleStart，since 前移）。
      const resubmitRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/submit-for-review`)
        .set("Authorization", `Bearer ${holderToken}`)
        .send({ deliverableUrl: "https://pan.example.com/f/rework-v2" })
        .expect(201);
      expect(resubmitRes.body.task.status).toBe("pending_review");

      // 第二轮：只有指导老师重新审批通过；部长本轮尚未再审。
      const instructorApproveRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${instructorToken}`)
        .send({ decision: "approved" })
        .expect(201);

      // 断言核心：`since` 收窄生效 → 第一轮陈旧的部长 approved 记录不计入本轮，
      // 双审仍判定未齐全，Task.status 必须仍停留在 pending_review（不得
      // 被误判提前推进为 completed，红线）。这是端到端 HTTP 层断言——真实
      // 走了 `reviewTask()` 内部的 `getCurrentReviewCycleStartAt()` 收窄逻辑，
      // 若 `since` 未生效，本断言会失败为 `completed`（已用改错 since 的对照
      // 验证过：把 since 传成本轮 `Task.updatedAt` 而非真正的 cycleStart 日志
      // 时间会导致下方独立复核断言假通过，故不额外用直接调用
      // `evaluateCreativeVideoDualReviewCompletion()` 重复验证，避免引入
      // 与被测逻辑不一致的第二套 since 计算口径）。
      expect(instructorApproveRes.body.task.status).toBe("pending_review");
      expect(instructorApproveRes.body.approval.reviewRound).toBe(
        "final_by_instructor_or_chair_deputy",
      );

      // 独立复核（不经 HTTP 层，直接用 `ApprovalService` 佐证 since 收窄的
      // 具体判据）：以第二轮真正的 cycleStart（`TaskStateLog` 中最近一条
      // `toStatus='pending_review'` 的 `createdAt`，与
      // `getCurrentReviewCycleStartAt()` 同一口径）为 since，双审应判定未齐全；
      // 若不传 since（退化为全量历史查询），则会把第一轮陈旧记录也计入，
      // 双审误判为齐全——两次对照证明"收窄"这一行为本身确实生效，而非
      // 恰好两轮都不齐全的巧合。
      const secondCycleStart = harness.db.taskStateLogs
        .filter((log) => log.taskId === task.id && log.toStatus === "pending_review")
        .reduce<Date>(
          (latest, log) => (log.createdAt.getTime() > latest.getTime() ? log.createdAt : latest),
          new Date(0),
        );
      const dualCompleteWithSince =
        await harness.approvalService.evaluateCreativeVideoDualReviewCompletion(
          task.id,
          secondCycleStart,
        );
      expect(dualCompleteWithSince).toBe(false);

      const dualCompleteWithoutSince =
        await harness.approvalService.evaluateCreativeVideoDualReviewCompletion(task.id);
      expect(dualCompleteWithoutSince).toBe(true);

      // 佐证：陈旧的第一轮部长 approved 记录确实仍在库中（未被清除，只是
      // 被 since 正确排除在本轮判定之外）。
      expect(
        harness.db.approvalRecords.filter(
          (r) =>
            r.subjectId === task.id &&
            r.reviewRound === "final_by_department_head" &&
            r.decision === "approved",
        ),
      ).toHaveLength(1);
    });
  });

  // =====================================================================
  // [3.2-11] POST /tasks/:id/cancel
  // =====================================================================
  describe("POST /tasks/:id/cancel", () => {
    it("[正常] 取消成功，联动释放关联 AvailabilityOverride(task_occupied)", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const task = makeTask({ createdByMemberId: deptHead.id, status: "accepted_in_progress" });
      harness.db.tasks.push(task);
      harness.db.availabilityOverrides.push({
        id: randomUUID(),
        memberId: deptHead.id,
        overrideType: "task_occupied",
        startAt: new Date(),
        endAt: new Date(Date.now() + 3600_000),
        sourceTaskId: task.id,
        note: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as AvailabilityOverride);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/cancel`)
        .set("Authorization", `Bearer ${token}`)
        .send({ reason: "需求方撤回需求" })
        .expect(201);

      expect(res.body.task.status).toBe("cancelled");
      expect(harness.db.availabilityOverrides.filter((o) => o.sourceTaskId === task.id)).toHaveLength(0);
    });

    it("[异常] 已 completed 任务尝试取消 → 409", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const task = makeTask({ createdByMemberId: deptHead.id, status: "completed" });
      harness.db.tasks.push(task);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/cancel`)
        .set("Authorization", `Bearer ${token}`)
        .send({ reason: "尝试取消" });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });
  });

  // =====================================================================
  // [3.2-12] GET /tasks/:id/state-logs
  // =====================================================================
  describe("GET /tasks/:id/state-logs", () => {
    it("[正常] 返回完整状态迁移历史（创建 + 派发 + direct_assign 自动确认共 3 条，按时间正序，G4 修复后如实反映两跳迁移）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, target);
      const taskType = makeTaskType();
      harness.db.taskTypes.push(taskType);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const createRes = await request(harness.app.getHttpServer())
        .post("/tasks")
        .set("Authorization", `Bearer ${token}`)
        .send(baseCreateTaskBody(taskType.id))
        .expect(201);
      const taskId = createRes.body.task.id;

      await request(harness.app.getHttpServer())
        .post(`/tasks/${taskId}/dispatch`)
        .set("Authorization", `Bearer ${token}`)
        .send({ method: "direct_assign", inviteeMemberId: target.id })
        .expect(201);

      const res = await request(harness.app.getHttpServer())
        .get(`/tasks/${taskId}/state-logs`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data).toHaveLength(3);
      expect(res.body.data[0].fromStatus).toBeNull();
      expect(res.body.data[0].toStatus).toBe("pending_dispatch");
      expect(res.body.data[1].fromStatus).toBe("pending_dispatch");
      expect(res.body.data[1].toStatus).toBe("dispatched_pending_accept");
      expect(res.body.data[2].fromStatus).toBe("dispatched_pending_accept");
      expect(res.body.data[2].toStatus).toBe("accepted_in_progress");
    });
  });

  // =====================================================================
  // [3.2-13] POST /tasks/:id/checklist-items
  // =====================================================================
  describe("POST /tasks/:id/checklist-items", () => {
    it("[正常] 挂载 SOP 清单项成功", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      harness.db.members.push(holder);
      const task = makeTask({ createdByMemberId: holder.id, status: "accepted_in_progress" });
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const token = await issueToken(harness.jwtService, holder.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/checklist-items`)
        .set("Authorization", `Bearer ${token}`)
        .send({ title: "检查白平衡" })
        .expect(201);

      expect(res.body.checklistItem.title).toBe("检查白平衡");
      expect(res.body.checklistItem.isDone).toBe(false);
      expect(res.body.checklistItem.sortOrder).toBe(1);
    });
  });

  // =====================================================================
  // [3.2-14] PATCH /tasks/checklist-items/:id
  // =====================================================================
  describe("PATCH /tasks/checklist-items/:id", () => {
    it("[正常] 勾选完成成功", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      harness.db.members.push(holder);
      const task = makeTask({ createdByMemberId: holder.id, status: "accepted_in_progress" });
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );
      const item = {
        id: randomUUID(),
        taskId: task.id,
        title: "检查白平衡",
        sourceKnowledgeItemId: null,
        isDone: false,
        sortOrder: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TaskChecklistItem;
      harness.db.taskChecklistItems.push(item);

      const token = await issueToken(harness.jwtService, holder.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/tasks/checklist-items/${item.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ isDone: true })
        .expect(200);

      expect(res.body.checklistItem.isDone).toBe(true);
    });
  });

  // =====================================================================
  // C-INPUT（docs/17 波C 表格）：全部 12 处 `:id` 形态路径参数此前零校验，
  // 非 UUID 字符串会被 `task.service.ts` 内部查询原样拼进 SQL 触发
  // Postgres 22P02 500。逐条验证每个改动过的端点确实 400（不是 500），且
  // 服务层从未被真正调用到（`VisibilityGuard` 通过后，`UuidParamPipe` 必须
  // 抢在 controller 方法体之前拦截）。
  // =====================================================================
  describe("C-INPUT：非 UUID 路径参数 → 400", () => {
    it("[GET /tasks/:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/tasks/not-a-uuid")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[PATCH /tasks/:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/tasks/not-a-uuid")
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /tasks/:id/dispatch] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/tasks/not-a-uuid/dispatch")
        .set("Authorization", `Bearer ${token}`)
        .send({ method: "square_claim" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /tasks/assignments/:id/respond] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/tasks/assignments/not-a-uuid/respond")
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "accept" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /tasks/:id/reassign] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/tasks/not-a-uuid/reassign")
        .set("Authorization", `Bearer ${token}`)
        .send({ newAssigneeMemberId: randomUUID(), reason: "人员调整" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[PATCH /tasks/:id/progress] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/tasks/not-a-uuid/progress")
        .set("Authorization", `Bearer ${token}`)
        .send({ progressStage: "shooting" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /tasks/:id/submit-for-review] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/tasks/not-a-uuid/submit-for-review")
        .set("Authorization", `Bearer ${token}`)
        .send({ deliverableUrl: "https://example.com/final.mp4" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /tasks/:id/review] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/tasks/not-a-uuid/review")
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /tasks/:id/cancel] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/tasks/not-a-uuid/cancel")
        .set("Authorization", `Bearer ${token}`)
        .send({ reason: "取消原因" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[GET /tasks/:id/state-logs] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/tasks/not-a-uuid/state-logs")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /tasks/:id/checklist-items] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/tasks/not-a-uuid/checklist-items")
        .set("Authorization", `Bearer ${token}`)
        .send({ title: "检查项" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[PATCH /tasks/checklist-items/:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/tasks/checklist-items/not-a-uuid")
        .set("Authorization", `Bearer ${token}`)
        .send({ isDone: true });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });
});
