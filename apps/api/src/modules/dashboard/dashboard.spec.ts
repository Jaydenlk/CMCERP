// `dashboard.spec.ts` — 《任务卡》T25 step3/验证命令，覆盖《接口》§3.8 全部
// 4 个端点的"正常/异常测试要点"。
//   [3.8-1] GET /dashboard/overview
//   [3.8-2] GET /dashboard/project/:id
//   [3.8-3] GET /dashboard/me
//   [3.8-4] GET /dashboard/export（含导出排队场景）
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { DashboardController } from "./dashboard.controller";
import { DashboardService } from "./dashboard.service";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { Task } from "../task/entities/task.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { Project } from "../project/entities/project.entity";
import { ProjectMember } from "../project/entities/project-member.entity";
import { Equipment } from "../equipment/entities/equipment.entity";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import { ContributionLedgerEntry } from "../contribution/entities/contribution-ledger-entry.entity";
import { FakeDashboardDb, makeFakeRepo } from "./test-support/fake-dashboard-db";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

const TEST_JWT_SECRET = "dashboard-spec-test-secret-not-for-production-77a";

interface TestHarness {
  app: INestApplication;
  db: FakeDashboardDb;
  jwtService: JwtService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeDashboardDb();
  const redis = new RedisMock();

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [DashboardController],
    providers: [
      DashboardService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
      { provide: getRepositoryToken(TimetableSlot), useValue: makeFakeRepo(db.timetableSlots) },
      { provide: getRepositoryToken(Task), useValue: makeFakeRepo(db.tasks) },
      { provide: getRepositoryToken(TaskAssignment), useValue: makeFakeRepo(db.taskAssignments) },
      { provide: getRepositoryToken(Project), useValue: makeFakeRepo(db.projects) },
      { provide: getRepositoryToken(ProjectMember), useValue: makeFakeRepo(db.projectMembers) },
      { provide: getRepositoryToken(Equipment), useValue: makeFakeRepo(db.equipment) },
      { provide: getRepositoryToken(BorrowRecord), useValue: makeFakeRepo(db.borrowRecords) },
      {
        provide: getRepositoryToken(ContributionLedgerEntry),
        useValue: makeFakeRepo(db.ledgerEntries),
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
  const id = overrides.id ?? randomUUID();
  return {
    id,
    memberId: overrides.memberId ?? randomUUID(),
    roleType: "project_leader",
    scopeProjectId: null,
    startedAt: new Date("2026-01-01T00:00:00.000Z"),
    endedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as RoleAssignment;
}

function makeTask(overrides: Partial<Task> = {}): Task {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    taskNo: `T-${id.slice(0, 8)}`,
    title: "测试任务",
    description: null,
    taskTypeId: randomUUID(),
    projectId: null,
    shootStartAt: new Date("2026-07-10T02:00:00.000Z"),
    shootLocation: "校内",
    deliverableType: "video",
    deliverableCount: null,
    deliverableFormat: null,
    deliverableDeadline: new Date("2026-07-20T00:00:00.000Z"),
    deliverableUsage: null,
    priority: "medium",
    requiredHeadcount: 1,
    requiredSkillTags: null,
    requiredEquipmentIds: null,
    requesterContact: null,
    originalVideoUrl: null,
    cloudDriveLink: null,
    sourceChannel: "web_manual",
    createdByMemberId: randomUUID(),
    status: "pending_dispatch",
    progressStage: "pre_communication",
    reworkCount: 0,
    currentReworkSourceApprovalId: null,
    deadlineExtendedOnRework: false,
    requiresApprovalToPublish: false,
    retentionArchivedAt: null,
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    updatedAt: new Date("2026-07-01T00:00:00.000Z"),
    ...overrides,
  } as Task;
}

function makeTaskAssignment(overrides: Partial<TaskAssignment> = {}): TaskAssignment {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    taskId: overrides.taskId ?? randomUUID(),
    method: "direct_assign",
    assignedByMemberId: randomUUID(),
    inviteeMemberId: null,
    claimedByMemberId: null,
    role: "both",
    recommendationReason: null,
    confirmStatus: "confirmed",
    declineReason: null,
    isReasonableDecline: null,
    confirmDeadline: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as TaskAssignment;
}

function makeProject(overrides: Partial<Project> = {}): Project {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    name: "测试项目",
    goal: null,
    department: "video",
    startAt: new Date("2026-01-01"),
    endAt: new Date("2026-12-31"),
    status: "active",
    wrapupReportKnowledgeItemId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Project;
}

function makeProjectMember(overrides: Partial<ProjectMember> = {}): ProjectMember {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    projectId: overrides.projectId ?? randomUUID(),
    memberId: overrides.memberId ?? randomUUID(),
    joinedAt: new Date("2026-01-01"),
    leftAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as ProjectMember;
}

function makeEquipment(overrides: Partial<Equipment> = {}): Equipment {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    assetNo: `EQ-${id.slice(0, 8)}`,
    categoryId: randomUUID(),
    name: "测试设备",
    status: "available",
    location: null,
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
    equipmentId: overrides.equipmentId ?? randomUUID(),
    borrowerMemberId: overrides.borrowerMemberId ?? randomUUID(),
    relatedTaskId: null,
    requestedStartAt: new Date("2026-07-05T00:00:00.000Z"),
    requestedEndAt: new Date("2026-07-06T00:00:00.000Z"),
    approvedByMemberId: null,
    conditionPhotoAttachment: null,
    signatureAttachment: null,
    status: "picked_up",
    pickedUpAt: new Date("2026-07-05T00:00:00.000Z"),
    returnedAt: null,
    overdueReminderSentAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as BorrowRecord;
}

function makeLedgerEntry(overrides: Partial<ContributionLedgerEntry> = {}): ContributionLedgerEntry {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    memberId: overrides.memberId ?? randomUUID(),
    sourceType: "task_completion",
    sourceTaskId: null,
    sourceHoldingTraceId: null,
    rawScore: 10,
    weightSnapshot: { difficulty: 1, quality: 1, timeliness: 1, role: 1 },
    weightedScore: 10,
    qualityRating: null,
    ratingRole: null,
    isNegative: false,
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    updatedAt: new Date("2026-07-01T00:00:00.000Z"),
    ...overrides,
  } as ContributionLedgerEntry;
}

describe("dashboard 模块（《接口》§3.8 全部 4 端点，只读聚合）", () => {
  let harness: TestHarness;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  // =====================================================================
  // [3.8-1] GET /dashboard/overview
  // =====================================================================
  describe("GET /dashboard/overview", () => {
    it("[正常] 部长查询总览成功，任务总览/人员负载/项目进度/设备使用/贡献排行/异常预警均返回", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff);

      const overdueTask = makeTask({
        status: "accepted_in_progress",
        deliverableDeadline: new Date("2020-01-01T00:00:00.000Z"), // 早已过期
      });
      const pendingDispatchTask = makeTask({ status: "pending_dispatch" });
      const pendingReviewTask = makeTask({ status: "pending_review" });
      harness.db.tasks.push(overdueTask, pendingDispatchTask, pendingReviewTask);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: overdueTask.id, inviteeMemberId: staff.id }),
      );

      const project = makeProject();
      harness.db.projects.push(project);

      const equipment = makeEquipment({ status: "borrowed" });
      harness.db.equipment.push(equipment);

      harness.db.ledgerEntries.push(makeLedgerEntry({ memberId: staff.id, weightedScore: 15 }));

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get("/dashboard/overview")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data.taskOverview.pending_dispatch).toBe(1);
      expect(res.body.data.taskOverview.pending_review).toBe(1);
      expect(res.body.data.memberWorkload).toEqual(
        expect.arrayContaining([expect.objectContaining({ memberId: staff.id, activeTaskCount: 1 })]),
      );
      expect(res.body.data.projectProgress).toEqual(
        expect.arrayContaining([expect.objectContaining({ projectId: project.id })]),
      );
      expect(res.body.data.equipmentUsage.borrowed).toBe(1);
      expect(res.body.data.contributionLeaderboard).toEqual(
        expect.arrayContaining([expect.objectContaining({ memberId: staff.id, totalScore: 15 })]),
      );
      expect(res.body.data.anomalies).toEqual({
        overdueCount: 1,
        pendingDispatchCount: 1,
        pendingReviewCount: 1,
      });
    });

    it("[异常] 干事查询总览 → 403（权限门槛 DH+）", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .get("/dashboard/overview")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
    });
  });

  // =====================================================================
  // [3.8-2] GET /dashboard/project/:id
  // =====================================================================
  describe("GET /dashboard/project/:id", () => {
    it("[正常] 本组项目组长查询本组项目看板成功", async () => {
      harness = await buildTestHarness();
      const leader = makeMember({ baseRole: "staff" });
      harness.db.members.push(leader);
      const project = makeProject();
      harness.db.projects.push(project);
      harness.db.roleAssignments.push(
        makeRoleAssignment({ memberId: leader.id, roleType: "project_leader", scopeProjectId: project.id }),
      );
      const task = makeTask({ projectId: project.id, status: "completed" });
      harness.db.tasks.push(task);
      harness.db.projectMembers.push(makeProjectMember({ projectId: project.id, memberId: leader.id }));

      const token = await issueToken(harness.jwtService, leader.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/dashboard/project/${project.id}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data.projectId).toBe(project.id);
      expect(res.body.data.taskOverview.completed).toBe(1);
      expect(res.body.data.members).toHaveLength(1);
    });

    it("[异常] 非本组组长查询他组项目 → 403", async () => {
      harness = await buildTestHarness();
      const otherLeader = makeMember({ baseRole: "staff" });
      harness.db.members.push(otherLeader);
      const project = makeProject();
      const otherProject = makeProject();
      harness.db.projects.push(project, otherProject);
      harness.db.roleAssignments.push(
        makeRoleAssignment({
          memberId: otherLeader.id,
          roleType: "project_leader",
          scopeProjectId: otherProject.id,
        }),
      );

      const token = await issueToken(harness.jwtService, otherLeader.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/dashboard/project/${project.id}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
    });

    it("[异常][G12] 非 UUID 的 :id → 400 VALIDATION_FAILED，不再触发 Postgres 22P02 500", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get("/dashboard/project/not-a-uuid")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[异常][G12] 合法格式 UUID 但记录不存在 → 仍是 404 NOT_FOUND（非 400）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/dashboard/project/${randomUUID()}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    });
  });

  // =====================================================================
  // [3.8-3] GET /dashboard/me
  // =====================================================================
  describe("GET /dashboard/me", () => {
    it("[正常] 仅返回本人任务/进度/贡献/设备/日程，不含他人数据", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      const other = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff, other);

      const myTask = makeTask({ createdByMemberId: staff.id, status: "accepted_in_progress" });
      const otherTask = makeTask({ createdByMemberId: other.id, status: "accepted_in_progress" });
      harness.db.tasks.push(myTask, otherTask);

      harness.db.ledgerEntries.push(makeLedgerEntry({ memberId: staff.id, weightedScore: 20 }));
      harness.db.ledgerEntries.push(makeLedgerEntry({ memberId: other.id, weightedScore: 999 }));

      harness.db.borrowRecords.push(makeBorrowRecord({ borrowerMemberId: staff.id }));
      harness.db.borrowRecords.push(makeBorrowRecord({ borrowerMemberId: other.id }));

      harness.db.timetableSlots.push({
        id: randomUUID(),
        memberId: staff.id,
        submissionId: randomUUID(),
        weekday: "mon",
        startHour: 9,
        endHour: 11,
        busyType: "class",
        label: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as TimetableSlot);

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .get("/dashboard/me")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data.tasks).toHaveLength(1);
      expect(res.body.data.tasks[0].id).toBe(myTask.id);
      expect(res.body.data.contribution.total).toBe(20);
      expect(res.body.data.equipment).toHaveLength(1);
      expect(res.body.data.schedule).toHaveLength(1);
    });
  });

  // =====================================================================
  // [3.8-4] GET /dashboard/export
  // =====================================================================
  describe("GET /dashboard/export", () => {
    it("[正常] 部长导出周报表（范围较小）同步返回", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get("/dashboard/export")
        .query({ format: "csv", range: "week" })
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data.queued).toBe(false);
      expect(res.body.data.format).toBe("csv");
    });

    it("[异常] 导出范围过大（学期）触发排队 → RATE_LIMITED，不同步阻塞", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get("/dashboard/export")
        .query({ format: "xlsx", range: "semester" })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe("RATE_LIMITED");
    });
  });
});
