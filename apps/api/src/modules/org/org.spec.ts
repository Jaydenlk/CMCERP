// `org.spec.ts` — 《任务卡》T05 step5/验证命令，覆盖《接口》§3.1 表格全部
// 9 个端点（不含 §3.1.1 课表子模块，归 T06）。
//
// 用例与表格行号对应关系见每个 `it()` 标题前缀 `[3.1-N]`：
//   [3.1-1] GET /org/members
//   [3.1-2] GET /org/members/:id
//   [3.1-3] PATCH /org/members/:id
//   [3.1-4] PATCH /org/members/:id/status
//   [3.1-5] POST /org/members/:id/skills
//   [3.1-6] DELETE /org/members/:memberId/skills/:skillId
//   [3.1-7] POST /org/role-assignments
//   [3.1-8] PATCH /org/role-assignments/:id/end
//   [3.1-9] GET /org/role-assignments
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { OrgController } from "./org.controller";
import { OrgService } from "./org.service";
import { Member } from "./entities/member.entity";
import { MemberSkill } from "./entities/member-skill.entity";
import { RoleAssignment } from "./entities/role-assignment.entity";
import { Task } from "../task/entities/task.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import {
  FakeBorrowRecordRepo,
  FakeMemberRepo,
  FakeMemberSkillRepo,
  FakeOrgDb,
  FakeRoleAssignmentRepo,
  FakeTaskAssignmentRepo,
  FakeTaskRepo,
} from "./test-support/fake-org-db";

import { PrivacyService } from "../privacy/privacy.service";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { AuditLog } from "../privacy/entities/audit-log.entity";
import { DataRetentionConfig } from "../privacy/entities/data-retention-config.entity";
import {
  FakeAuditLogRepo,
  FakeDataRetentionConfigRepo,
  FakePrivacyDb,
} from "../privacy/test-support/fake-privacy-db";

import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

const TEST_JWT_SECRET = "org-spec-test-secret-not-for-production-use-32c";

interface TestHarness {
  app: INestApplication;
  db: FakeOrgDb;
  privacyDb: FakePrivacyDb;
  jwtService: JwtService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeOrgDb();
  const privacyDb = new FakePrivacyDb();
  const redis = new RedisMock();

  const memberRepo = new FakeMemberRepo(db);
  const roleAssignmentRepo = new FakeRoleAssignmentRepo(db);

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [OrgController],
    providers: [
      OrgService,
      VisibilityGuard,
      PrivacyService,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      // Member/RoleAssignment 复用同一对实例，供 `OrgService` 与
      // `VisibilityGuard` 两处 `@InjectRepository` 共享同一份数据。
      { provide: getRepositoryToken(Member), useValue: memberRepo },
      { provide: getRepositoryToken(RoleAssignment), useValue: roleAssignmentRepo },
      { provide: getRepositoryToken(MemberSkill), useValue: new FakeMemberSkillRepo(db) },
      { provide: getRepositoryToken(Task), useValue: new FakeTaskRepo(db) },
      { provide: getRepositoryToken(TaskAssignment), useValue: new FakeTaskAssignmentRepo(db) },
      { provide: getRepositoryToken(BorrowRecord), useValue: new FakeBorrowRecordRepo(db) },
      { provide: getRepositoryToken(AuditLog), useValue: new FakeAuditLogRepo(privacyDb) },
      {
        provide: getRepositoryToken(DataRetentionConfig),
        useValue: new FakeDataRetentionConfigRepo(privacyDb),
      },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  return { app, db, privacyDb, jwtService };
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
    department: "photo",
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
    roleType: "system_admin",
    scopeProjectId: null,
    assignedByMemberId: randomUUID(),
    startedAt: new Date(),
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
    taskNo: `TASK-${id.slice(0, 8)}`,
    title: "测试任务",
    description: null,
    taskTypeId: randomUUID(),
    projectId: null,
    shootStartAt: new Date(),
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

/** G17（docs/14 §4 缺口台账）：`computeDepartureClearance()` 回填测试用构造器。 */
function makeBorrowRecord(overrides: Partial<BorrowRecord> = {}): BorrowRecord {
  return {
    id: randomUUID(),
    equipmentId: overrides.equipmentId ?? randomUUID(),
    borrowerMemberId: overrides.borrowerMemberId ?? randomUUID(),
    relatedTaskId: null,
    requestedStartAt: new Date("2026-08-01T09:00:00.000Z"),
    requestedEndAt: new Date("2026-08-01T11:00:00.000Z"),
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

describe("org 模块（《接口》§3.1 全部 9 端点）", () => {
  let harness: TestHarness;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  // =====================================================================
  // [3.1-1] GET /org/members
  // =====================================================================
  describe("GET /org/members", () => {
    it("[正常] DH+ 查询返回完整手机号，ST 查询同一接口返回打码手机号", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staffCaller = makeMember({ baseRole: "staff" });
      const target = makeMember({ name: "小明", phone: "13800001234", department: "photo" });
      harness.db.members.push(deptHead, staffCaller, target);

      const dhToken = await issueToken(harness.jwtService, deptHead.id);
      const dhRes = await request(harness.app.getHttpServer())
        .get("/org/members")
        .set("Authorization", `Bearer ${dhToken}`)
        .expect(200);
      const dhRow = dhRes.body.data.find((m: { id: string }) => m.id === target.id);
      expect(dhRow.phone).toBe("13800001234");
      expect(typeof dhRes.body.meta.total).toBe("number");

      const staffToken = await issueToken(harness.jwtService, staffCaller.id);
      const staffRes = await request(harness.app.getHttpServer())
        .get("/org/members")
        .set("Authorization", `Bearer ${staffToken}`)
        .expect(200);
      const staffRow = staffRes.body.data.find((m: { id: string }) => m.id === target.id);
      expect(staffRow.phone).toBe("138****1234");
      expect(staffRow.name).toBe("小明");
    });

    it("[异常] ST 尝试通过 GET /org/members/:id 查看他人试图绕过列表打码 → FORBIDDEN_VISIBILITY", async () => {
      harness = await buildTestHarness();
      const staffCaller = makeMember({ baseRole: "staff" });
      const other = makeMember({ baseRole: "staff", phone: "13900005678" });
      harness.db.members.push(staffCaller, other);

      const token = await issueToken(harness.jwtService, staffCaller.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/org/members/${other.id}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
    });
  });

  // =====================================================================
  // [3.1-2] GET /org/members/:id
  // =====================================================================
  describe("GET /org/members/:id", () => {
    it("[正常] 本人查自己完整信息成功", async () => {
      harness = await buildTestHarness();
      const self = makeMember({ name: "本人", phone: "13711112222" });
      harness.db.members.push(self);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/org/members/${self.id}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.member.id).toBe(self.id);
      expect(res.body.member.phone).toBe("13711112222");
    });

    it("[异常] 干事查真实存在的他人 id 与查编造的 id 均返回相同 403（防枚举）", async () => {
      harness = await buildTestHarness();
      const staffCaller = makeMember({ baseRole: "staff" });
      const realOther = makeMember({ baseRole: "staff" });
      harness.db.members.push(staffCaller, realOther);

      const token = await issueToken(harness.jwtService, staffCaller.id);
      const realRes = await request(harness.app.getHttpServer())
        .get(`/org/members/${realOther.id}`)
        .set("Authorization", `Bearer ${token}`);
      const fakeRes = await request(harness.app.getHttpServer())
        .get(`/org/members/${randomUUID()}`)
        .set("Authorization", `Bearer ${token}`);

      expect(realRes.status).toBe(403);
      expect(fakeRes.status).toBe(403);
      expect(realRes.body).toEqual(fakeRes.body); // 字节级一致，防枚举
      expect(realRes.body.error.code).toBe("FORBIDDEN_VISIBILITY");
    });
  });

  // =====================================================================
  // [3.1-3] PATCH /org/members/:id
  // =====================================================================
  describe("PATCH /org/members/:id", () => {
    it("[正常] 本人修改专业/联系方式成功", async () => {
      harness = await buildTestHarness();
      const self = makeMember({ major: "新闻学", phone: "13611112222" });
      harness.db.members.push(self);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/members/${self.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ major: "广播电视学", phone: "13699998888" })
        .expect(200);

      expect(res.body.member.major).toBe("广播电视学");
      expect(res.body.member.phone).toBe("13699998888");
    });

    it("[红线] 干事尝试修改 baseRole 字段 → 服务端白名单静默忽略，不抛错，返回体不含该字段变化", async () => {
      harness = await buildTestHarness();
      const self = makeMember({ baseRole: "staff" });
      harness.db.members.push(self);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/members/${self.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ baseRole: "department_head", major: "计算机科学" })
        .expect(200); // 红线：不得抛错

      expect(res.body.member.baseRole).toBe("staff"); // 静默忽略，未生效
      expect(res.body.member.major).toBe("计算机科学"); // 白名单内字段仍正常生效
      const stored = harness.db.members.find((m) => m.id === self.id);
      expect(stored?.baseRole).toBe("staff");
    });
  });

  // =====================================================================
  // [3.1-4] PATCH /org/members/:id/status
  // =====================================================================
  describe("PATCH /org/members/:id/status", () => {
    it("[正常] 全部任务已结清时成功迁移为 departed，并写入 1 条 AuditLog(config_change)", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff", status: "active" });
      harness.db.members.push(deptHead, target);
      // 该成员名下有一条任务，但已是终态，不阻塞离队
      harness.db.tasks.push(
        makeTask({ createdByMemberId: target.id, status: "completed" }),
      );

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/members/${target.id}/status`)
        .set("Authorization", `Bearer ${token}`)
        .send({ status: "departed" })
        .expect(200);

      expect(res.body.member.status).toBe("departed");
      const auditRows = harness.privacyDb.auditLogs.filter(
        (a) => a.targetMemberId === target.id,
      );
      expect(auditRows).toHaveLength(1);
      expect(auditRows[0]?.actionType).toBe("config_change");
    });

    it("[异常] 非法迁移 departed→active → STATE_TRANSITION_ILLEGAL", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({
        baseRole: "staff",
        status: "departed",
        departedAt: new Date(),
      });
      harness.db.members.push(deptHead, target);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/members/${target.id}/status`)
        .set("Authorization", `Bearer ${token}`)
        .send({ status: "active" });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });

    it("[异常] 存在未结清任务时尝试迁 departed 被拒绝 → BUSINESS_RULE_REJECTED，返回体列出具体未结清项", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff", status: "active" });
      harness.db.members.push(deptHead, target);
      const outstandingTask = makeTask({
        createdByMemberId: target.id,
        status: "accepted_in_progress",
      });
      harness.db.tasks.push(outstandingTask);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/members/${target.id}/status`)
        .set("Authorization", `Bearer ${token}`)
        .send({ status: "departed" });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("BUSINESS_RULE_REJECTED");
      expect(res.body.outstandingTaskIds).toContain(outstandingTask.id);

      const stored = harness.db.members.find((m) => m.id === target.id);
      expect(stored?.status).toBe("active"); // 拒绝后状态不得被改动
    });

    it("[异常][G17] 存在未归还设备（BorrowRecord.status=picked_up）时尝试迁 departed 被真实拦截 → BUSINESS_RULE_REJECTED，返回体列出该设备 id", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff", status: "active" });
      harness.db.members.push(deptHead, target);
      const outstandingRecord = makeBorrowRecord({
        borrowerMemberId: target.id,
        status: "picked_up",
      });
      harness.db.borrowRecords.push(outstandingRecord);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/members/${target.id}/status`)
        .set("Authorization", `Bearer ${token}`)
        .send({ status: "departed" });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("BUSINESS_RULE_REJECTED");
      expect(res.body.outstandingEquipmentIds).toContain(outstandingRecord.equipmentId);

      const stored = harness.db.members.find((m) => m.id === target.id);
      expect(stored?.status).toBe("active"); // 拒绝后状态不得被改动
    });

    it("[异常][G17] 未归还设备横跨全部非终态（pending_approval/approved/picked_up/overdue）均被真实列为未结清", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff", status: "active" });
      harness.db.members.push(deptHead, target);
      const pending = makeBorrowRecord({ borrowerMemberId: target.id, status: "pending_approval" });
      const approved = makeBorrowRecord({ borrowerMemberId: target.id, status: "approved" });
      const overdue = makeBorrowRecord({ borrowerMemberId: target.id, status: "overdue" });
      harness.db.borrowRecords.push(pending, approved, overdue);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/members/${target.id}/status`)
        .set("Authorization", `Bearer ${token}`)
        .send({ status: "departed" });

      expect(res.status).toBe(422);
      expect(res.body.outstandingEquipmentIds).toEqual(
        expect.arrayContaining([pending.equipmentId, approved.equipmentId, overdue.equipmentId]),
      );
      expect(res.body.outstandingEquipmentIds).toHaveLength(3);
    });

    it("[正常][G17] 设备记录均为终态（returned/rejected）时不阻塞离队，且离队成功", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff", status: "active" });
      harness.db.members.push(deptHead, target);
      harness.db.borrowRecords.push(
        makeBorrowRecord({ borrowerMemberId: target.id, status: "returned" }),
        makeBorrowRecord({ borrowerMemberId: target.id, status: "rejected" }),
      );

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/members/${target.id}/status`)
        .set("Authorization", `Bearer ${token}`)
        .send({ status: "departed" })
        .expect(200);

      expect(res.body.member.status).toBe("departed");
    });

    it("[异常][G17] 其他成员的未归还设备不得计入本人 outstandingEquipmentIds（R9 边界）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff", status: "active" });
      const other = makeMember({ baseRole: "staff", status: "active" });
      harness.db.members.push(deptHead, target, other);
      const otherRecord = makeBorrowRecord({ borrowerMemberId: other.id, status: "picked_up" });
      harness.db.borrowRecords.push(otherRecord);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/members/${target.id}/status`)
        .set("Authorization", `Bearer ${token}`)
        .send({ status: "departed" })
        .expect(200);

      expect(res.body.member.status).toBe("departed"); // target 自己无未归还设备，不受 other 记录影响
    });
  });

  // =====================================================================
  // [3.1-5] POST /org/members/:id/skills
  // =====================================================================
  describe("POST /org/members/:id/skills", () => {
    it("[正常] 新增技能标签成功", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/org/members/${self.id}/skills`)
        .set("Authorization", `Bearer ${token}`)
        .send({ skillCategory: "photography", skillTag: "人像", proficiency: "skilled" })
        .expect(201);

      expect(res.body.skill.skillTag).toBe("人像");
      expect(harness.db.memberSkills).toHaveLength(1);
    });

    it("[异常] 重复登记同一 (skillCategory,skillTag) → VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);
      harness.db.memberSkills.push({
        id: randomUUID(),
        memberId: self.id,
        skillCategory: "photography",
        skillTag: "人像",
        proficiency: "novice",
        equipmentProficiencyTags: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as MemberSkill);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/org/members/${self.id}/skills`)
        .set("Authorization", `Bearer ${token}`)
        .send({ skillCategory: "photography", skillTag: "人像", proficiency: "expert" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
      expect(res.body.error.message).toContain("已经登记过了");
    });

    it("[异常] 传入不在枚举表内的 skillTag → VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/org/members/${self.id}/skills`)
        .set("Authorization", `Bearer ${token}`)
        .send({ skillCategory: "photography", skillTag: "不存在的标签", proficiency: "novice" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });

  // =====================================================================
  // [3.1-6] DELETE /org/members/:memberId/skills/:skillId
  // =====================================================================
  describe("DELETE /org/members/:memberId/skills/:skillId", () => {
    it("[正常] 删除成功", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);
      const skill: MemberSkill = {
        id: randomUUID(),
        memberId: self.id,
        skillCategory: "photography",
        skillTag: "人像",
        proficiency: "novice",
        equipmentProficiencyTags: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as MemberSkill;
      harness.db.memberSkills.push(skill);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .delete(`/org/members/${self.id}/skills/${skill.id}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body).toEqual({ success: true });
      expect(harness.db.memberSkills).toHaveLength(0);
    });

    it("[异常] 删除不存在的技能 ID → NOT_FOUND", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .delete(`/org/members/${self.id}/skills/${randomUUID()}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    });
  });

  // =====================================================================
  // [3.1-7] POST /org/role-assignments
  // =====================================================================
  describe("POST /org/role-assignments", () => {
    it("[正常] 部长指定干事为器材管理员成功，同一时刻仅一条生效记录", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post("/org/role-assignments")
        .set("Authorization", `Bearer ${token}`)
        .send({ memberId: staff.id, roleType: "equipment_manager" })
        .expect(201);

      expect(res.body.roleAssignment.roleType).toBe("equipment_manager");
      expect(res.body.roleAssignment.endedAt).toBeNull();
      expect(res.body.roleAssignment.assignedByMemberId).toBe(deptHead.id);

      const activeCount = harness.db.roleAssignments.filter(
        (r) => r.memberId === staff.id && r.roleType === "equipment_manager" && r.endedAt === null,
      ).length;
      expect(activeCount).toBe(1);
    });

    it("[异常] roleType='project_leader' 缺 scopeProjectId → VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post("/org/role-assignments")
        .set("Authorization", `Bearer ${token}`)
        .send({ memberId: staff.id, roleType: "project_leader" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[异常] 同一 memberId+roleType 已存在生效记录时重复指定 → RESOURCE_CONFLICT", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff);
      harness.db.roleAssignments.push(
        makeRoleAssignment({ memberId: staff.id, roleType: "equipment_manager" }),
      );

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post("/org/role-assignments")
        .set("Authorization", `Bearer ${token}`)
        .send({ memberId: staff.id, roleType: "equipment_manager" });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("RESOURCE_CONFLICT");
    });
  });

  // =====================================================================
  // [3.1-8] PATCH /org/role-assignments/:id/end
  // =====================================================================
  describe("PATCH /org/role-assignments/:id/end", () => {
    it("[正常] 卸任后 endedAt 写入，后续查询该角色不再生效", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff);
      const assignment = makeRoleAssignment({ memberId: staff.id, roleType: "equipment_manager" });
      harness.db.roleAssignments.push(assignment);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/role-assignments/${assignment.id}/end`)
        .set("Authorization", `Bearer ${token}`)
        .send({ endedAt: new Date().toISOString() })
        .expect(200);

      expect(res.body.roleAssignment.endedAt).not.toBeNull();

      const listRes = await request(harness.app.getHttpServer())
        .get("/org/role-assignments")
        .set("Authorization", `Bearer ${token}`)
        .query({ memberId: staff.id, activeOnly: "true" })
        .expect(200);
      expect(listRes.body).toHaveLength(0);
    });

    it("[异常] 对已卸任记录重复调用 → STATE_TRANSITION_ILLEGAL", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff);
      const assignment = makeRoleAssignment({
        memberId: staff.id,
        roleType: "equipment_manager",
        endedAt: new Date(),
      });
      harness.db.roleAssignments.push(assignment);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/role-assignments/${assignment.id}/end`)
        .set("Authorization", `Bearer ${token}`)
        .send({ endedAt: new Date().toISOString() });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });
  });

  // =====================================================================
  // [3.1-9] GET /org/role-assignments
  // =====================================================================
  describe("GET /org/role-assignments", () => {
    it("[正常] DH+ 查询当前生效的项目组长/器材管理员列表", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staffA = makeMember({ baseRole: "staff" });
      const staffB = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staffA, staffB);
      harness.db.roleAssignments.push(
        makeRoleAssignment({ memberId: staffA.id, roleType: "equipment_manager" }),
        makeRoleAssignment({ memberId: staffB.id, roleType: "project_leader", scopeProjectId: randomUUID() }),
      );

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get("/org/role-assignments")
        .set("Authorization", `Bearer ${token}`)
        .query({ activeOnly: "true" })
        .expect(200);

      expect(res.body).toHaveLength(2);
    });

    it("[异常] ST 查询他人角色列表 → FORBIDDEN_VISIBILITY", async () => {
      harness = await buildTestHarness();
      const staffCaller = makeMember({ baseRole: "staff" });
      const other = makeMember({ baseRole: "staff" });
      harness.db.members.push(staffCaller, other);
      harness.db.roleAssignments.push(
        makeRoleAssignment({ memberId: other.id, roleType: "equipment_manager" }),
      );

      const token = await issueToken(harness.jwtService, staffCaller.id);
      const res = await request(harness.app.getHttpServer())
        .get("/org/role-assignments")
        .set("Authorization", `Bearer ${token}`)
        .query({ memberId: other.id });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
    });
  });

  // =====================================================================
  // C-INPUT（docs/17 波C 表格）：7 处 `:id`/`:memberId`/`:skillId` 形态路径
  // 参数此前零校验，非 UUID 字符串会被 `org.service.ts` 内部查询原样拼进
  // SQL 触发 Postgres 22P02 500。
  // =====================================================================
  describe("C-INPUT：非 UUID 路径参数 → 400", () => {
    it("[GET /org/members/:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .get("/org/members/not-a-uuid")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[PATCH /org/members/:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/org/members/not-a-uuid")
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[PATCH /org/members/:id/status] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/org/members/not-a-uuid/status")
        .set("Authorization", `Bearer ${token}`)
        .send({ status: "active" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /org/members/:id/skills] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/org/members/not-a-uuid/skills")
        .set("Authorization", `Bearer ${token}`)
        .send({ skillCategory: "photography", skillTag: "人像", proficiency: "novice" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[DELETE /org/members/:memberId/skills/:skillId] :memberId 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .delete(`/org/members/not-a-uuid/skills/${randomUUID()}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[DELETE /org/members/:memberId/skills/:skillId] :skillId 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .delete(`/org/members/${staff.id}/skills/not-a-uuid`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[PATCH /org/role-assignments/:id/end] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/org/role-assignments/not-a-uuid/end")
        .set("Authorization", `Bearer ${token}`)
        .send({ endedAt: new Date().toISOString() });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });
});
