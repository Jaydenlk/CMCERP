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
//   [3.2-10] POST /tasks/:id/review（双审分支 [待T13补充]，见下方 SKIP 用例）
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

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

const TEST_JWT_SECRET = "task-spec-test-secret-not-for-production-use-32c";
/** `Date.getUTCDay()`（0=周日）与 `TimetableSlot.weekday` 枚举的映射，需与 `task.service.ts` 完全一致 */
const WEEKDAYS: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

interface TestHarness {
  app: INestApplication;
  db: FakeTaskDb;
  jwtService: JwtService;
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
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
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
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  return { app, db, jwtService };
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
    it("[正常] 三种派发方式（direct_assign/square_claim/assign_confirm）均成功流转到 dispatched_pending_accept", async () => {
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

      const directRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${taskDirect.id}/dispatch`)
        .set("Authorization", `Bearer ${token}`)
        .send({ method: "direct_assign", inviteeMemberId: targetA.id })
        .expect(201);
      expect(directRes.body.task.status).toBe("dispatched_pending_accept");
      expect(directRes.body.assignment.confirmStatus).toBe("confirmed");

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

    it("[异常] 项目组长（仅 +PL，无 DH+/IC）尝试跳过初审直接终审 → 403", async () => {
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

      const token = await issueToken(harness.jwtService, projectLeader.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/review`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
    });

    it("[异常] 创意视频未双审齐全时尝试标记 completed → BUSINESS_RULE_REJECTED（[待T13补充] 桩实现）", async () => {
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
        .send({ decision: "approved" });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("BUSINESS_RULE_REJECTED");
      expect(res.body.error.message).toContain("翻拍视频");
    });

    // [待T13补充]（《任务卡》T12 STOP 点明文授权 SKIP，卡 661 行）：创意视频
    // "部长 + 指导老师双审都通过后才进入 completed"、"仅过一项不得完成"、
    // "指导老师不可用时主席可代审"、"48 小时未完成双审自动触发
    // EscalationRecord 升级通知主席" 四类场景，均依赖 `ApprovalRecord`
    // （T13 范围）持久化累计的独立审批意见与超时扫描机制，本任务尚未建成
    // 该实体/定时任务，无法安全落地与断言，故整体跳过。T13 完成后必须
        // 回填本用例为真实断言并消除本 SKIP，否则按《任务卡》T13 残留扫描判违规。
    it.skip("[SKIP][待T13补充] 创意视频双审都通过后进入 completed；仅过一项不得完成；48 小时超时触发 EscalationRecord 升级 — 需 ApprovalRecord（T13）落地后回填", () => {
      // 意图断言（T13 回填时启用）：
      // 1. 部长通过 + 指导老师通过（两条独立 ApprovalRecord）后 Task.status === 'completed'。
      // 2. 仅部长通过、指导老师未审时 Task.status 仍为 'pending_review'（不得误判 completed）。
      // 3. 指导老师不可用（请假/联系不上）时主席代审，ApprovalRecord.isChairDeputyForInstructor=true。
      // 4. 双审超过 48 小时未完成，断言系统生成 EscalationRecord（或等价领域事件）。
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
    it("[正常] 返回完整状态迁移历史（创建 + 派发共 2 条，按时间正序）", async () => {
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

      expect(res.body.data).toHaveLength(2);
      expect(res.body.data[0].fromStatus).toBeNull();
      expect(res.body.data[0].toStatus).toBe("pending_dispatch");
      expect(res.body.data[1].fromStatus).toBe("pending_dispatch");
      expect(res.body.data[1].toStatus).toBe("dispatched_pending_accept");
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
});
