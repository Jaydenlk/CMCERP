// `project.spec.ts` — 《任务卡》T19 验证命令，覆盖《接口》§3.4 全部 7 个
// `project/` 端点的"正常/异常测试要点"+结项前置校验。
//
// 用例与表格行号对应关系见每个 `it()` 标题前缀 `[3.4-N]`：
//   [3.4-1] POST /projects
//   [3.4-2] GET /projects
//   [3.4-3] GET /projects/:id
//   [3.4-4] PATCH /projects/:id
//   [3.4-5] POST /projects/:id/members
//   [3.4-6] DELETE /projects/:id/members/:memberId
//   [3.4-7] POST /projects/:id/close（含结项前置任务终态校验）
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { ProjectController } from "./project.controller";
import { ProjectService } from "./project.service";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { Project } from "./entities/project.entity";
import { ProjectMember } from "./entities/project-member.entity";
import { Task } from "../task/entities/task.entity";
import {
  FakeMemberRepo,
  FakeProjectDb,
  FakeProjectMemberRepo,
  FakeProjectRepo,
  FakeRoleAssignmentRepo,
  FakeTaskRepo,
  makeFakeRepo,
} from "./test-support/fake-project-db";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";
// G57：`ProjectService` 现注入真实 `FilesService`（`coverAssetId` fileId
// 存在性校验逻辑本身就是本卡待验证的行为，不 mock，同
// `../equipment/equipment.spec.ts` 一致处理手法）。
import { FilesService } from "../files/files.service";
import { UploadedFile } from "../files/entities/uploaded-file.entity";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";

const TEST_JWT_SECRET = "project-spec-test-secret-not-for-production-32c";

interface TestHarness {
  app: INestApplication;
  db: FakeProjectDb;
  jwtService: JwtService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeProjectDb();
  const redis = new RedisMock();

  const memberRepo = new FakeMemberRepo(db);
  const roleAssignmentRepo = new FakeRoleAssignmentRepo(db);

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [ProjectController],
    providers: [
      ProjectService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      // G57：真实 `FilesService`，见文件头注释"依赖方向"一节。
      FilesService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      // Member/RoleAssignment 复用同一对实例，供 `ProjectService` 与
      // `VisibilityGuard` 两处 `@InjectRepository` 共享同一份数据。
      { provide: getRepositoryToken(Member), useValue: memberRepo },
      { provide: getRepositoryToken(RoleAssignment), useValue: roleAssignmentRepo },
      { provide: getRepositoryToken(Project), useValue: new FakeProjectRepo(db) },
      { provide: getRepositoryToken(ProjectMember), useValue: new FakeProjectMemberRepo(db) },
      { provide: getRepositoryToken(Task), useValue: new FakeTaskRepo(db) },
      // G57：`FilesService` 完整依赖面（见 `test-support/fake-project-db.ts` 头注释）。
      { provide: getRepositoryToken(UploadedFile), useValue: makeFakeRepo(db.uploadedFiles) },
      { provide: getRepositoryToken(BorrowRecord), useValue: makeFakeRepo(db.borrowRecords) },
      {
        provide: getRepositoryToken(TimetableSubmission),
        useValue: makeFakeRepo(db.timetableSubmissions),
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
    roleType: "project_leader",
    scopeProjectId: randomUUID(),
    assignedByMemberId: randomUUID(),
    startedAt: new Date(),
    endedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as RoleAssignment;
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: randomUUID(),
    name: "毕业季拍摄组",
    goal: "记录毕业季全过程",
    department: "joint",
    startAt: new Date("2026-06-01"),
    endAt: new Date("2026-07-31"),
    status: "active",
    published: false,
    publicVisible: false,
    coverAssetId: null,
    wrapupReportKnowledgeItemId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Project;
}

/**
 * G57：`coverAssetId` 场景固件——值现在必须是真实存在的 `uploaded_files.id`
 * （`FilesService.assertFileExists()` 校验，见 `equipment.spec.ts`
 * `makeUploadedFile()` 一致处理手法）。
 */
function makeUploadedFile(overrides: Partial<UploadedFile> = {}): UploadedFile {
  return {
    id: randomUUID(),
    objectKey: randomUUID(),
    originalName: "cover.jpg",
    mimeType: "image/jpeg",
    sizeBytes: 12345,
    uploaderMemberId: randomUUID(),
    entityType: null,
    entityId: null,
    createdAt: new Date(),
    ...overrides,
  } as UploadedFile;
}

function makeProjectMember(overrides: Partial<ProjectMember> = {}): ProjectMember {
  return {
    id: randomUUID(),
    projectId: overrides.projectId ?? randomUUID(),
    memberId: overrides.memberId ?? randomUUID(),
    joinedAt: new Date(),
    leftAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as ProjectMember;
}

function makeTask(overrides: Partial<Task> = {}): Task {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    taskNo: `T-${id.slice(0, 8)}`,
    title: "测试任务",
    description: null,
    taskTypeId: randomUUID(),
    projectId: overrides.projectId ?? null,
    shootStartAt: new Date(),
    shootLocation: "校园",
    deliverableType: "视频",
    deliverableCount: null,
    deliverableFormat: null,
    deliverableDeadline: new Date(),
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
    status: "completed",
    progressStage: "delivery",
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

describe("project 模块（《接口》§3.4 全部 7 端点）", () => {
  let harness: TestHarness;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  // =====================================================================
  // [3.4-1] POST /projects
  // =====================================================================
  describe("POST /projects", () => {
    it("[正常] 部长（DH+）创建项目成功，默认 status='active'", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post("/projects")
        .set("Authorization", `Bearer ${token}`)
        .send({
          name: "军训宣传组",
          goal: "记录军训全过程",
          department: "joint",
          startAt: "2026-09-01",
          endAt: "2026-09-15",
        })
        .expect(201);

      expect(res.body.project.name).toBe("军训宣传组");
      expect(res.body.project.status).toBe("active");
      expect(res.body.project.department).toBe("joint");
      expect(harness.db.projects).toHaveLength(1);
    });

    it("[异常] 干事（ST）尝试创建项目 → 403 FORBIDDEN_ROLE", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .post("/projects")
        .set("Authorization", `Bearer ${token}`)
        .send({
          name: "干事自建项目",
          department: "photo",
          startAt: "2026-09-01",
          endAt: "2026-09-15",
        });

      expect(res.status).toBe(403);
      expect(harness.db.projects).toHaveLength(0);
    });

    // G57：创建时可选带封面（对称于既有 published/publicVisible 创建即可选）。
    it("[G57 正常] 创建项目时带上已存在的 coverAssetId 成功", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const uploadedCover = makeUploadedFile({ uploaderMemberId: deptHead.id });
      harness.db.uploadedFiles.push(uploadedCover);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post("/projects")
        .set("Authorization", `Bearer ${token}`)
        .send({
          name: "带封面新建项目",
          department: "photo",
          startAt: "2026-09-01",
          endAt: "2026-09-15",
          coverAssetId: uploadedCover.id,
        })
        .expect(201);

      expect(res.body.project.coverAssetId).toBe(uploadedCover.id);
    });

    it("[G57 异常] 创建项目时 coverAssetId 引用不存在的 fileId → 400 COVER_ASSET_NOT_FOUND，不建项目", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post("/projects")
        .set("Authorization", `Bearer ${token}`)
        .send({
          name: "悬空封面新建项目",
          department: "photo",
          startAt: "2026-09-01",
          endAt: "2026-09-15",
          coverAssetId: randomUUID(),
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("COVER_ASSET_NOT_FOUND");
      expect(harness.db.projects).toHaveLength(0);
    });
  });

  // =====================================================================
  // [3.4-2] GET /projects
  // =====================================================================
  describe("GET /projects", () => {
    it("[正常] 部长（DH+）查看全部项目（含自己不在其中的项目）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      harness.db.projects.push(makeProject(), makeProject());

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get("/projects")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data).toHaveLength(2);
    });

    it("[正常] 干事（ST）仅看到自己所在项目，看不到未加入的项目", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const ownProject = makeProject({ name: "自己所在项目" });
      const otherProject = makeProject({ name: "未加入项目" });
      harness.db.projects.push(ownProject, otherProject);
      harness.db.projectMembers.push(
        makeProjectMember({ projectId: ownProject.id, memberId: staff.id }),
      );

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .get("/projects")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].name).toBe("自己所在项目");
    });
  });

  // =====================================================================
  // [3.4-3] GET /projects/:id
  // =====================================================================
  describe("GET /projects/:id", () => {
    it("[正常] 本组成员（ST）查看本组项目成功", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const project = makeProject();
      harness.db.projects.push(project);
      harness.db.projectMembers.push(
        makeProjectMember({ projectId: project.id, memberId: staff.id }),
      );

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/projects/${project.id}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.project.id).toBe(project.id);
    });

    it("[异常] 非本组干事查看 → 403", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const project = makeProject();
      harness.db.projects.push(project);
      // staff 未加入该项目——不放入 projectMembers。

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/projects/${project.id}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
    });
  });

  // =====================================================================
  // [3.4-4] PATCH /projects/:id
  // =====================================================================
  describe("PATCH /projects/:id", () => {
    it("[正常] 部长（DH+）更新项目名称/目标成功", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const project = makeProject();
      harness.db.projects.push(project);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/projects/${project.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "改名后的项目", goal: "新目标" })
        .expect(200);

      expect(res.body.project.name).toBe("改名后的项目");
      expect(res.body.project.goal).toBe("新目标");
    });

    it("[异常] PATCH 请求携带 status 字段被静默剔除，不改变项目状态（红线：状态只能经 close 端点迁移）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const project = makeProject({ status: "active" });
      harness.db.projects.push(project);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/projects/${project.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "改名", status: "archived" })
        .expect(200);

      expect(res.body.project.status).toBe("active");
    });

    // G57：管理端设作品封面（docs/17 台账，landing 作品墙"作品封面/片子截帧"）。
    it("[G57 正常] 部长（DH+）用已存在的 fileId 设置封面成功", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const project = makeProject();
      harness.db.projects.push(project);
      const uploadedCover = makeUploadedFile({ uploaderMemberId: deptHead.id });
      harness.db.uploadedFiles.push(uploadedCover);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/projects/${project.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ coverAssetId: uploadedCover.id })
        .expect(200);

      expect(res.body.project.coverAssetId).toBe(uploadedCover.id);
    });

    it("[G57 异常] 引用不存在的 fileId → 400 COVER_ASSET_NOT_FOUND", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const project = makeProject();
      harness.db.projects.push(project);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/projects/${project.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ coverAssetId: randomUUID() });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("COVER_ASSET_NOT_FOUND");
      expect(harness.db.projects.find((p) => p.id === project.id)?.coverAssetId).toBeNull();
    });

    it("[G57 正常] 传 null 清空已设置的封面，不校验存在性", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const uploadedCover = makeUploadedFile({ uploaderMemberId: deptHead.id });
      harness.db.uploadedFiles.push(uploadedCover);
      const project = makeProject({ coverAssetId: uploadedCover.id });
      harness.db.projects.push(project);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/projects/${project.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ coverAssetId: null })
        .expect(200);

      expect(res.body.project.coverAssetId).toBeNull();
    });

    it("[G57 异常] 非 DH+（普通干事）设置封面 → 403 FORBIDDEN_ROLE（权限与既有 published/publicVisible PATCH 一致，未新造权限）", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const project = makeProject();
      harness.db.projects.push(project);
      const uploadedCover = makeUploadedFile({ uploaderMemberId: staff.id });
      harness.db.uploadedFiles.push(uploadedCover);

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/projects/${project.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ coverAssetId: uploadedCover.id });

      expect(res.status).toBe(403);
    });
  });

  // =====================================================================
  // [3.4-5] POST /projects/:id/members
  // =====================================================================
  describe("POST /projects/:id/members", () => {
    it("[正常] 本组项目组长（+PL）为本组添加成员成功", async () => {
      harness = await buildTestHarness();
      const project = makeProject();
      harness.db.projects.push(project);
      const leader = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(leader, target);
      harness.db.roleAssignments.push(
        makeRoleAssignment({ memberId: leader.id, scopeProjectId: project.id }),
      );

      const token = await issueToken(harness.jwtService, leader.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/projects/${project.id}/members`)
        .set("Authorization", `Bearer ${token}`)
        .send({ memberId: target.id })
        .expect(201);

      expect(res.body.member.memberId).toBe(target.id);
      expect(res.body.member.leftAt).toBeNull();
      expect(harness.db.projectMembers).toHaveLength(1);
    });

    it("[异常] 重复加入 → 409 RESOURCE_CONFLICT", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, target);
      const project = makeProject();
      harness.db.projects.push(project);
      harness.db.projectMembers.push(makeProjectMember({ projectId: project.id, memberId: target.id }));

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/projects/${project.id}/members`)
        .set("Authorization", `Bearer ${token}`)
        .send({ memberId: target.id });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("RESOURCE_CONFLICT");
    });

    it("[异常] 非本组项目组长（+PL）为他组添加成员 → 403 FORBIDDEN_ROLE", async () => {
      harness = await buildTestHarness();
      const otherProject = makeProject();
      const targetProject = makeProject();
      harness.db.projects.push(otherProject, targetProject);
      const leader = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(leader, target);
      // leader 只带 otherProject，不带 targetProject
      harness.db.roleAssignments.push(
        makeRoleAssignment({ memberId: leader.id, scopeProjectId: otherProject.id }),
      );

      const token = await issueToken(harness.jwtService, leader.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/projects/${targetProject.id}/members`)
        .set("Authorization", `Bearer ${token}`)
        .send({ memberId: target.id });

      expect(res.status).toBe(403);
      expect(harness.db.projectMembers).toHaveLength(0);
    });
  });

  // =====================================================================
  // [3.4-6] DELETE /projects/:id/members/:memberId
  // =====================================================================
  describe("DELETE /projects/:id/members/:memberId", () => {
    it("[正常] 部长（DH+）移出成员成功，写入 leftAt", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, target);
      const project = makeProject();
      harness.db.projects.push(project);
      const membership = makeProjectMember({ projectId: project.id, memberId: target.id });
      harness.db.projectMembers.push(membership);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .delete(`/projects/${project.id}/members/${target.id}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.member.leftAt).not.toBeNull();
      const stored = harness.db.projectMembers.find((m) => m.id === membership.id);
      expect(stored?.leftAt).not.toBeNull();
    });

    it("[异常] 移出不在项目中的成员 → 404 NOT_FOUND", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, target);
      const project = makeProject();
      harness.db.projects.push(project);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .delete(`/projects/${project.id}/members/${target.id}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(404);
    });
  });

  // =====================================================================
  // [3.4-7] POST /projects/:id/close（含结项前置任务终态校验）
  // =====================================================================
  describe("POST /projects/:id/close", () => {
    it("[正常] 全部任务终态后结项成功", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const project = makeProject({ status: "active" });
      harness.db.projects.push(project);
      harness.db.tasks.push(
        makeTask({ projectId: project.id, status: "completed" }),
        makeTask({ projectId: project.id, status: "cancelled" }),
        makeTask({ projectId: project.id, status: "archived" }),
      );

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/projects/${project.id}/close`)
        .set("Authorization", `Bearer ${token}`)
        .send({})
        .expect(201);

      expect(res.body.project.status).toBe("closed");
    });

    it("[异常] 有 accepted_in_progress 任务时结项 → 422 BUSINESS_RULE_REJECTED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const project = makeProject({ status: "active" });
      harness.db.projects.push(project);
      harness.db.tasks.push(
        makeTask({ projectId: project.id, status: "completed" }),
        makeTask({ projectId: project.id, status: "accepted_in_progress" }),
      );

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/projects/${project.id}/close`)
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("BUSINESS_RULE_REJECTED");
      const stored = harness.db.projects.find((p) => p.id === project.id);
      expect(stored?.status).toBe("active"); // 拒绝后状态不得被改动
    });

    it("[异常] 已是 closed 终态后再次结项 → 409 STATE_TRANSITION_ILLEGAL", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const project = makeProject({ status: "closed" });
      harness.db.projects.push(project);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/projects/${project.id}/close`)
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });
  });

  // -------------------------------------------------------------------
  // C-INPUT（docs/17 波C 表格）：6 处 `:id` 形态路径参数此前零校验，非 UUID
  // 字符串会被 `project.service.ts` 内部查询原样拼进 SQL 触发 Postgres
  // 22P02 500。
  // -------------------------------------------------------------------
  describe("C-INPUT：非 UUID 路径参数 → 400", () => {
    it("[GET /projects/:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .get("/projects/not-a-uuid")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[PATCH /projects/:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/projects/not-a-uuid")
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /projects/:id/members] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/projects/not-a-uuid/members")
        .set("Authorization", `Bearer ${token}`)
        .send({ memberId: randomUUID() });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[DELETE /projects/:id/members/:memberId] :id 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .delete(`/projects/not-a-uuid/members/${randomUUID()}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[DELETE /projects/:id/members/:memberId] :memberId 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const project = makeProject();
      harness.db.members.push(deptHead);
      harness.db.projects.push(project);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .delete(`/projects/${project.id}/members/not-a-uuid`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /projects/:id/close] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/projects/not-a-uuid/close")
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });
});
