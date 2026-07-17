// `task-batch-token.controller.spec.ts` — G48（docs/25 §「G48 — task 域
// batch-token 后端 HTTP 端点缺」）HTTP 契约层锚定测试。
//
// 覆盖：
//   [1] GET /tasks/batch-token：未认证 401；权限不足 403；token 不存在 →
//       valid:false；token 存在 → valid:true + 完整 payload 回显（peek 不消费）。
//   [2] POST /tasks/batch-dispatch：消费 token 后逐条真调
//       `TaskService.dispatchTask()`，`Task.status` 真实迁移（非空转断言）；
//       token 已消费/伪造 → 409 STATE_TRANSITION_ILLEGAL；显式 taskIds 越出
//       token 绑定集合 → 400 VALIDATION_FAILED；重放同一 token 第二次提交
//       → 409（一次性语义端到端验证，与 store 层单测/集成测试互补——这里
//       验证的是"controller 真的调用了 consumeToken() 而非只 peek"）。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import type Redis from "ioredis";
import request from "supertest";

import { TaskBatchTokenController } from "./task-batch-token.controller";
import { TaskBatchTokenStore } from "./task-batch-token.store";
import { TaskService } from "./task.service";
import { Task } from "./entities/task.entity";
import { TaskType } from "./entities/task-type.entity";
import { TaskAssignment } from "./entities/task-assignment.entity";
import { TaskStateLog } from "./entities/task-state-log.entity";
import { TaskChecklistItem } from "./entities/task-checklist-item.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { AvailabilityOverride } from "../org/timetable/entities/availability-override.entity";
import { FakeTaskDb, makeFakeRepo, makeFakeTaskAssignmentRepo } from "./test-support/fake-task-db";
import { ApprovalRecord } from "../approval/entities/approval-record.entity";
import { ApprovalService } from "../approval/approval.service";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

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

const TEST_JWT_SECRET = "task-batch-token-spec-test-secret-32chars";

interface TestHarness {
  app: INestApplication;
  db: FakeTaskDb;
  jwtService: JwtService;
  tokenStore: TaskBatchTokenStore;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeTaskDb();
  const authRedis = new RedisMock();
  const taskBatchRedis = new RedisMock() as unknown as Redis;
  const tokenStore = new TaskBatchTokenStore(taskBatchRedis);

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [TaskBatchTokenController],
    providers: [
      TaskService,
      ApprovalService,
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
      { provide: REDIS_CLIENT, useValue: authRedis },
      { provide: IM_CHANNEL_REGISTRY, useValue: { feishu: undefined } },
      { provide: TaskBatchTokenStore, useValue: tokenStore },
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
  return { app, db, jwtService, tokenStore };
}

async function issueJwt(jwtService: JwtService, memberId: string): Promise<string> {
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

describe("TaskBatchTokenController（G48 batch-token HTTP 端点）", () => {
  let harness: TestHarness;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  describe("GET /tasks/batch-token", () => {
    it("[异常] 未认证 → 401", async () => {
      harness = await buildTestHarness();
      const res = await request(harness.app.getHttpServer()).get("/tasks/batch-token").query({
        token: "whatever",
      });
      expect(res.status).toBe(401);
    });

    it("[异常] 干事（非 DH/PL）→ 403 FORBIDDEN_ROLE（权限对齐既有 dispatch 端点 DH+|+PL）", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueJwt(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/tasks/batch-token")
        .set("Authorization", `Bearer ${token}`)
        .query({ token: "whatever" });

      expect(res.status).toBe(403);
    });

    it("[正常] 部长：token 不存在 → valid:false, taskIds:[]", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const jwt = await issueJwt(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .get("/tasks/batch-token")
        .set("Authorization", `Bearer ${jwt}`)
        .query({ token: "forged-token" })
        .expect(200);

      expect(res.body).toEqual({ valid: false, taskIds: [] });
    });

    it("[正常] 部长：真实 token → valid:true + payload 回显，peek 不消费（可重复读）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const jwt = await issueJwt(harness.jwtService, deptHead.id);

      const taskA = randomUUID();
      const taskB = randomUUID();
      const token = await harness.tokenStore.issueToken({
        action: "dispatch",
        taskIds: [taskA, taskB],
        method: "direct_assign",
      });

      const res1 = await request(harness.app.getHttpServer())
        .get("/tasks/batch-token")
        .set("Authorization", `Bearer ${jwt}`)
        .query({ token })
        .expect(200);
      expect(res1.body).toEqual({
        valid: true,
        taskIds: [taskA, taskB],
        method: "direct_assign",
      });

      // peek 不消费：第二次仍能读到。
      const res2 = await request(harness.app.getHttpServer())
        .get("/tasks/batch-token")
        .set("Authorization", `Bearer ${jwt}`)
        .query({ token })
        .expect(200);
      expect(res2.body.valid).toBe(true);
    });
  });

  describe("POST /tasks/batch-dispatch", () => {
    it("[正常] 消费 token 后逐条真调 dispatchTask()，Task.status 真实迁移", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const invitee = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, invitee);
      const taskType = makeTaskType();
      harness.db.taskTypes.push(taskType);
      const taskA = makeTask({ taskTypeId: taskType.id, createdByMemberId: deptHead.id });
      const taskB = makeTask({ taskTypeId: taskType.id, createdByMemberId: deptHead.id });
      harness.db.tasks.push(taskA, taskB);

      const jwt = await issueJwt(harness.jwtService, deptHead.id);
      const token = await harness.tokenStore.issueToken({
        action: "dispatch",
        taskIds: [taskA.id, taskB.id],
        method: "direct_assign",
      });

      const res = await request(harness.app.getHttpServer())
        .post("/tasks/batch-dispatch")
        .set("Authorization", `Bearer ${jwt}`)
        .send({ token, method: "direct_assign", inviteeMemberId: invitee.id })
        .expect(201);

      expect(res.body.dispatched.sort()).toEqual([taskA.id, taskB.id].sort());
      expect(res.body.failed).toEqual([]);

      const persistedA = harness.db.tasks.find((t) => t.id === taskA.id);
      const persistedB = harness.db.tasks.find((t) => t.id === taskB.id);
      expect(persistedA?.status).toBe("accepted_in_progress");
      expect(persistedB?.status).toBe("accepted_in_progress");
    });

    it("[核心] 一次性消费：同一 token 提交两次，第二次 409 STATE_TRANSITION_ILLEGAL（重放拒）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const invitee = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, invitee);
      const taskType = makeTaskType();
      harness.db.taskTypes.push(taskType);
      const task = makeTask({ taskTypeId: taskType.id, createdByMemberId: deptHead.id });
      harness.db.tasks.push(task);

      const jwt = await issueJwt(harness.jwtService, deptHead.id);
      const token = await harness.tokenStore.issueToken({
        action: "dispatch",
        taskIds: [task.id],
        method: "direct_assign",
      });

      await request(harness.app.getHttpServer())
        .post("/tasks/batch-dispatch")
        .set("Authorization", `Bearer ${jwt}`)
        .send({ token, method: "direct_assign", inviteeMemberId: invitee.id })
        .expect(201);

      const replay = await request(harness.app.getHttpServer())
        .post("/tasks/batch-dispatch")
        .set("Authorization", `Bearer ${jwt}`)
        .send({ token, method: "direct_assign", inviteeMemberId: invitee.id });

      expect(replay.status).toBe(409);
      expect(replay.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });

    it("[异常] 伪造 token → 409 STATE_TRANSITION_ILLEGAL", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const jwt = await issueJwt(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/tasks/batch-dispatch")
        .set("Authorization", `Bearer ${jwt}`)
        .send({ token: "forged-token", method: "direct_assign" });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });

    it("[异常] 显式 taskIds 越出 token 绑定集合 → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const taskType = makeTaskType();
      harness.db.taskTypes.push(taskType);
      const boundTask = makeTask({ taskTypeId: taskType.id, createdByMemberId: deptHead.id });
      const outsideTask = makeTask({ taskTypeId: taskType.id, createdByMemberId: deptHead.id });
      harness.db.tasks.push(boundTask, outsideTask);

      const jwt = await issueJwt(harness.jwtService, deptHead.id);
      const token = await harness.tokenStore.issueToken({
        action: "dispatch",
        taskIds: [boundTask.id],
        method: "direct_assign",
      });

      const res = await request(harness.app.getHttpServer())
        .post("/tasks/batch-dispatch")
        .set("Authorization", `Bearer ${jwt}`)
        .send({ token, taskIds: [outsideTask.id], method: "direct_assign" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[异常] 未认证 → 401", async () => {
      harness = await buildTestHarness();
      const res = await request(harness.app.getHttpServer())
        .post("/tasks/batch-dispatch")
        .send({ token: "whatever", method: "direct_assign" });
      expect(res.status).toBe(401);
    });
  });
});
