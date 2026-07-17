// `timetable.spec.ts` — 《任务卡》T06 验证命令/step5，覆盖《接口》§3.1.1
// 表格全部 5 个课表端点的"正常/异常测试要点"（原 4 个 T06 交付 + G63 补的
// `GET /org/timetable/submissions`）。与 T02 的
// `timetable-state-machine.spec.ts` 分工：T02 测实体状态机本身（危险区
// 锚定命令 `--testPathPattern="modules/org/timetable/timetable-state-machine\.spec\.ts$"`），
// 本文件测 REST 层行为（本任务锚定命令
// `--testPathPattern="modules/org/timetable/timetable\.spec\.ts$"`）。
//
// 用例与表格行号对应关系见每个 `it()` 标题前缀 `[3.1.1-N]`：
//   [3.1.1-1] POST /org/timetable/submissions
//   [3.1.1-2] PATCH /org/timetable/submissions/:id/confirm
//   [3.1.1-3] PATCH /org/timetable/submissions/:id/flag-incorrect
//   [3.1.1-4] GET /org/timetable/slots
//   [3.1.1-5] GET /org/timetable/submissions（G63，docs/14 §4 G63 行）
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { TimetableController } from "./timetable.controller";
import { TimetableService } from "./timetable.service";
import { Member } from "../entities/member.entity";
import { RoleAssignment } from "../entities/role-assignment.entity";
import { TimetableSlot } from "./entities/timetable-slot.entity";
import { TimetableSubmission } from "./entities/timetable-submission.entity";
import { ProjectMember } from "../../project/entities/project-member.entity";
import {
  FakeBorrowRecordRepo,
  FakeMemberRepo,
  FakeProjectMemberRepo,
  FakeRoleAssignmentRepo,
  FakeTimetableDb,
  FakeTimetableSlotRepo,
  FakeTimetableSubmissionRepo,
  FakeUploadedFileRepo,
} from "./test-support/fake-timetable-db";

import { VisibilityGuard } from "../../privacy/guards/visibility.guard";
import { JwtStrategy } from "../../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../../auth/auth.constants";
// C-4（docs/17 §2 波C）补充：`TimetableService` 现注入真实 `FilesService`
// （`rawImageAttachment` fileId 存在性校验）。
import { FilesService } from "../../files/files.service";
import { UploadedFile } from "../../files/entities/uploaded-file.entity";
import { BorrowRecord } from "../../equipment/entities/borrow-record.entity";

const TEST_JWT_SECRET = "timetable-spec-test-secret-not-for-production-32c";

interface TestHarness {
  app: INestApplication;
  db: FakeTimetableDb;
  jwtService: JwtService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeTimetableDb();
  const redis = new RedisMock();

  const memberRepo = new FakeMemberRepo(db);
  const roleAssignmentRepo = new FakeRoleAssignmentRepo(db);

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [TimetableController],
    providers: [
      TimetableService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      // C-4 补充：真实 `FilesService`（不 mock，`assertFileExists()` 的存在性
      // 校验逻辑本身就是本卡待验证的行为）。
      FilesService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      // Member/RoleAssignment 复用同一对实例，供 `TimetableService` 与
      // `VisibilityGuard` 两处 `@InjectRepository` 共享同一份数据。
      { provide: getRepositoryToken(Member), useValue: memberRepo },
      { provide: getRepositoryToken(RoleAssignment), useValue: roleAssignmentRepo },
      { provide: getRepositoryToken(TimetableSubmission), useValue: new FakeTimetableSubmissionRepo(db) },
      { provide: getRepositoryToken(TimetableSlot), useValue: new FakeTimetableSlotRepo(db) },
      { provide: getRepositoryToken(ProjectMember), useValue: new FakeProjectMemberRepo(db) },
      // C-4 补充：`FilesService` 完整依赖面。
      { provide: getRepositoryToken(UploadedFile), useValue: new FakeUploadedFileRepo(db) },
      { provide: getRepositoryToken(BorrowRecord), useValue: new FakeBorrowRecordRepo(db) },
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

function makeSubmission(overrides: Partial<TimetableSubmission> = {}): TimetableSubmission {
  return {
    id: randomUUID(),
    memberId: overrides.memberId ?? randomUUID(),
    submitChannel: "bot_ocr",
    submittedByMemberId: overrides.memberId ?? randomUUID(),
    rawImageAttachment: ["https://example.test/timetable.png"],
    ocrRawResult: null,
    confirmStatus: "pending_confirmation",
    confirmedByMemberId: null,
    confirmedAt: null,
    correctionNote: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as TimetableSubmission;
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

function makeSlot(overrides: Partial<TimetableSlot> = {}): TimetableSlot {
  return {
    id: randomUUID(),
    memberId: overrides.memberId ?? randomUUID(),
    submissionId: overrides.submissionId ?? randomUUID(),
    weekday: "mon",
    startHour: 8,
    endHour: 10,
    busyType: "class",
    label: "高等数学",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as TimetableSlot;
}

describe("org/timetable 模块（《接口》§3.1.1 全部 5 端点）", () => {
  let harness: TestHarness;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  // =====================================================================
  // [3.1.1-1] POST /org/timetable/submissions
  // =====================================================================
  describe("POST /org/timetable/submissions", () => {
    it("[正常] 本人转发截图（bot_ocr）提交课表成功，生成 confirmStatus='pending_confirmation'", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);
      // C-4（docs/17 §2 波C）"四附件接线"：`rawImageAttachment` 数组元素现在
      // 必须是真实存在的 `uploaded_files.id`（`FilesService.assertFileExists()`
      // 校验，见 `timetable.service.ts` `createSubmission()`），不能再用任意
      // URL 字符串占位。
      const uploadedImage = {
        id: randomUUID(),
        objectKey: randomUUID(),
        originalName: "timetable.png",
        mimeType: "image/png",
        sizeBytes: 2048,
        uploaderMemberId: self.id,
        entityType: null,
        entityId: null,
        createdAt: new Date(),
      } as UploadedFile;
      harness.db.uploadedFiles.push(uploadedImage);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .post("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .send({
          memberId: self.id,
          submitChannel: "bot_ocr",
          rawImageAttachment: [uploadedImage.id],
          slots: [{ weekday: "mon", startHour: 8, endHour: 10, busyType: "class", label: "高数" }],
        })
        .expect(201);

      expect(res.body.submission.memberId).toBe(self.id);
      expect(res.body.submission.confirmStatus).toBe("pending_confirmation");
      expect(res.body.submission.submittedByMemberId).toBe(self.id);
      expect(res.body.slots).toHaveLength(1);
      expect(res.body.slots[0].unconfirmed).toBe(true);
      expect(harness.db.submissions).toHaveLength(1);
    });

    it("[异常，C-4 新增校验] rawImageAttachment 引用不存在的 fileId → 404 NOT_FOUND", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .post("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .send({
          memberId: self.id,
          submitChannel: "bot_ocr",
          rawImageAttachment: [randomUUID()],
        });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    });

    it("[回归防护] 非 UUID 形态的 rawImageAttachment（如 Bot IM 附件引用 attachment://xxx）不触发 fileId 存在性校验，原样放行", async () => {
      // 与 `submit_timetable_ocr` Bot 工具（T30，见
      // `../../bot/orchestrator/actions/submit-timetable-ocr.action.ts`）共用
      // 同一 `createSubmission()`；该工具的 `rawImageAttachment` 是飞书 IM
      // 附件引用字符串，非本地上传 fileId，C-4 新增的存在性校验不得破坏这条
      // 既有能力（见 `timetable.service.ts` `createSubmission()` 头部注释）。
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .post("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .send({
          memberId: self.id,
          submitChannel: "bot_ocr",
          rawImageAttachment: ["attachment://fake-1"],
        });

      expect(res.status).toBe(201);
    });

    it("[正常] 部长（DH+）为任意成员代填课表成功", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, target);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .send({ memberId: target.id, submitChannel: "dept_head_fill" })
        .expect(201);

      expect(res.body.submission.memberId).toBe(target.id);
      expect(res.body.submission.submittedByMemberId).toBe(deptHead.id);
      expect(res.body.submission.confirmStatus).toBe("pending_confirmation");
    });

    // T19 回填（消除 T06 遗留的"待 T19 补充"TODO 标记）：`isMemberInProjectLeaderGroup()`
    // 从此前恒 `false` 的安全默认桩升级为真实 `Project`/`ProjectMember` 联表
    // 查询，原"安全默认拒绝"单条用例现拆为"本组成员代填成功"/"非本组拒绝"
    // 两条真实场景，见《任务卡》T19 step3 明文要求。
    it("[正常] 项目组长为本组当前有效成员代填课表成功（真实 ProjectMember 联表判定）", async () => {
      harness = await buildTestHarness();
      const projectLeader = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(projectLeader, target);
      const scopeProjectId = randomUUID();
      harness.db.roleAssignments.push(
        makeRoleAssignment({
          memberId: projectLeader.id,
          roleType: "project_leader",
          scopeProjectId,
        }),
      );
      harness.db.projectMembers.push(
        makeProjectMember({ projectId: scopeProjectId, memberId: target.id }),
      );

      const token = await issueToken(harness.jwtService, projectLeader.id);
      const res = await request(harness.app.getHttpServer())
        .post("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .send({ memberId: target.id, submitChannel: "project_leader_fill" })
        .expect(201);

      expect(res.body.submission.memberId).toBe(target.id);
      expect(res.body.submission.submittedByMemberId).toBe(projectLeader.id);
      expect(harness.db.submissions).toHaveLength(1);
    });

    it("[异常] 项目组长尝试代填非本组成员 → 403 FORBIDDEN_VISIBILITY（真实联表判定：目标成员不在 ProjectMember 当前有效名单内）", async () => {
      harness = await buildTestHarness();
      const projectLeader = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(projectLeader, target);
      const scopeProjectId = randomUUID();
      harness.db.roleAssignments.push(
        makeRoleAssignment({
          memberId: projectLeader.id,
          roleType: "project_leader",
          scopeProjectId,
        }),
      );
      // 目标成员从未加入 `scopeProjectId` 对应的项目——`projectMembers` 无匹配记录。

      const token = await issueToken(harness.jwtService, projectLeader.id);
      const res = await request(harness.app.getHttpServer())
        .post("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .send({ memberId: target.id, submitChannel: "project_leader_fill" });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
      expect(harness.db.submissions).toHaveLength(0);
    });

    it("[异常] 项目组长尝试代填已被移出本组的成员（leftAt 非空）→ 403 FORBIDDEN_VISIBILITY", async () => {
      harness = await buildTestHarness();
      const projectLeader = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(projectLeader, target);
      const scopeProjectId = randomUUID();
      harness.db.roleAssignments.push(
        makeRoleAssignment({
          memberId: projectLeader.id,
          roleType: "project_leader",
          scopeProjectId,
        }),
      );
      // 目标成员曾是本组成员，但已被移出（`leftAt` 非空，联动
      // `DELETE /projects/:id/members/:memberId`，见《接口》§3.4 行6判据）。
      harness.db.projectMembers.push(
        makeProjectMember({ projectId: scopeProjectId, memberId: target.id, leftAt: new Date() }),
      );

      const token = await issueToken(harness.jwtService, projectLeader.id);
      const res = await request(harness.app.getHttpServer())
        .post("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .send({ memberId: target.id, submitChannel: "project_leader_fill" });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
    });

    it("[异常] 项目组长角色已卸任后仍尝试代填 → 403 FORBIDDEN_VISIBILITY", async () => {
      harness = await buildTestHarness();
      const formerLeader = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(formerLeader, target);
      harness.db.roleAssignments.push(
        makeRoleAssignment({
          memberId: formerLeader.id,
          roleType: "project_leader",
          endedAt: new Date(),
        }),
      );

      const token = await issueToken(harness.jwtService, formerLeader.id);
      const res = await request(harness.app.getHttpServer())
        .post("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .send({ memberId: target.id, submitChannel: "project_leader_fill" });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
    });
  });

  // =====================================================================
  // [3.1.1-2] PATCH /org/timetable/submissions/:id/confirm
  // =====================================================================
  describe("PATCH /org/timetable/submissions/:id/confirm", () => {
    it("[正常] 本人确认后 confirmStatus='confirmed'，写入 confirmedByMemberId/confirmedAt", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);
      const submission = makeSubmission({ memberId: self.id });
      harness.db.submissions.push(submission);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/timetable/submissions/${submission.id}/confirm`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.submission.confirmStatus).toBe("confirmed");
      expect(res.body.submission.confirmedByMemberId).toBe(self.id);
      expect(res.body.submission.confirmedAt).not.toBeNull();
    });

    it("[异常] 部长尝试代替本人确认 → 403 FORBIDDEN_ROLE（确认动作严格限定本人，区别于代填动作）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const owner = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, owner);
      const submission = makeSubmission({ memberId: owner.id });
      harness.db.submissions.push(submission);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/timetable/submissions/${submission.id}/confirm`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
      const stored = harness.db.submissions.find((s) => s.id === submission.id);
      expect(stored?.confirmStatus).toBe("pending_confirmation"); // 拒绝后状态不得被改动
    });
  });

  // =====================================================================
  // [3.1.1-3] PATCH /org/timetable/submissions/:id/flag-incorrect
  // =====================================================================
  describe("PATCH /org/timetable/submissions/:id/flag-incorrect", () => {
    it("[正常] 本人标记有误后状态转 flagged_incorrect", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);
      const submission = makeSubmission({ memberId: self.id });
      harness.db.submissions.push(submission);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/timetable/submissions/${submission.id}/flag-incorrect`)
        .set("Authorization", `Bearer ${token}`)
        .send({ correctionNote: "周三第三节其实没课" })
        .expect(200);

      expect(res.body.submission.confirmStatus).toBe("flagged_incorrect");
      expect(res.body.submission.correctionNote).toBe("周三第三节其实没课");
    });

    it("[异常] 已是 confirmed 终态后再标记有误 → 409 STATE_TRANSITION_ILLEGAL", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);
      const submission = makeSubmission({
        memberId: self.id,
        confirmStatus: "confirmed",
        confirmedByMemberId: self.id,
        confirmedAt: new Date(),
      });
      harness.db.submissions.push(submission);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .patch(`/org/timetable/submissions/${submission.id}/flag-incorrect`)
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
      expect(res.body.error.message).toContain("已经确认过了");
      const stored = harness.db.submissions.find((s) => s.id === submission.id);
      expect(stored?.confirmStatus).toBe("confirmed"); // 拒绝后状态不得被改动
    });
  });

  // =====================================================================
  // [3.1.1-4] GET /org/timetable/slots
  // =====================================================================
  describe("GET /org/timetable/slots", () => {
    it("[正常] 返回结果每条携带 unconfirmed 标注（pending_confirmation→true，confirmed→false）", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);

      const pendingSubmission = makeSubmission({ memberId: self.id });
      const confirmedSubmission = makeSubmission({
        memberId: self.id,
        confirmStatus: "confirmed",
        confirmedByMemberId: self.id,
        confirmedAt: new Date(),
      });
      harness.db.submissions.push(pendingSubmission, confirmedSubmission);
      harness.db.slots.push(
        makeSlot({ memberId: self.id, submissionId: pendingSubmission.id, weekday: "mon" }),
        makeSlot({ memberId: self.id, submissionId: confirmedSubmission.id, weekday: "tue" }),
      );

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .get("/org/timetable/slots")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data).toHaveLength(2);
      const mondaySlot = res.body.data.find((s: { weekday: string }) => s.weekday === "mon");
      const tuesdaySlot = res.body.data.find((s: { weekday: string }) => s.weekday === "tue");
      expect(mondaySlot.unconfirmed).toBe(true);
      expect(tuesdaySlot.unconfirmed).toBe(false);
    });

    it("[异常] flagged_incorrect 来源仍标 unconfirmed:true，不得被当作已确认数据静默使用", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);
      const flaggedSubmission = makeSubmission({
        memberId: self.id,
        confirmStatus: "flagged_incorrect",
        correctionNote: "周五下午其实有课",
      });
      harness.db.submissions.push(flaggedSubmission);
      harness.db.slots.push(
        makeSlot({ memberId: self.id, submissionId: flaggedSubmission.id, weekday: "fri" }),
      );

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .get("/org/timetable/slots")
        .set("Authorization", `Bearer ${token}`)
        .query({ weekday: "fri" })
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].unconfirmed).toBe(true);
    });
  });

  // =====================================================================
  // [3.1.1-5] GET /org/timetable/submissions（G63，docs/14 §4 G63 行）
  //
  // 权限判据同 `listSlots()`（`SELF`｜`DH+`｜`+PL` 本组，见
  // `timetable.service.ts#listSubmissions()` 头部注释），用例结构比照上方
  // POST 代填的 R9 三态（DH+ 放行 / 本组 PL 放行 / 非本组 PL 拒绝）。
  // =====================================================================
  describe("GET /org/timetable/submissions", () => {
    it("[正常，G63 缺口①] 只传照片没时段的提交 POST 后，可通过本端点按 id 寻址找到——修复前这类提交无任何关联 TimetableSlot，GET /org/timetable/slots 永远查不到它", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);
      const uploadedImage = {
        id: randomUUID(),
        objectKey: randomUUID(),
        originalName: "timetable.png",
        mimeType: "image/png",
        sizeBytes: 2048,
        uploaderMemberId: self.id,
        entityType: null,
        entityId: null,
        createdAt: new Date(),
      } as UploadedFile;
      harness.db.uploadedFiles.push(uploadedImage);

      const token = await issueToken(harness.jwtService, self.id);
      const postRes = await request(harness.app.getHttpServer())
        .post("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .send({
          memberId: self.id,
          submitChannel: "bot_ocr",
          rawImageAttachment: [uploadedImage.id],
          // 刻意不带 slots——这正是 G63 缺口①的场景：无任何关联 TimetableSlot。
        })
        .expect(201);
      const submissionId = postRes.body.submission.id;
      expect(postRes.body.slots).toHaveLength(0);

      const listRes = await request(harness.app.getHttpServer())
        .get("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(listRes.body.data).toHaveLength(1);
      expect(listRes.body.data[0].id).toBe(submissionId);
      expect(listRes.body.data[0].confirmStatus).toBe("pending_confirmation");
      expect(listRes.body.meta).toEqual({ page: 1, pageSize: 20, total: 1 });
    });

    it("[正常，G63 缺口②] confirmStatus=flagged_incorrect 过滤只返回该状态提交，不与 pending_confirmation/confirmed 混在一起", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);
      const pending = makeSubmission({ memberId: self.id, confirmStatus: "pending_confirmation" });
      const flagged = makeSubmission({
        memberId: self.id,
        confirmStatus: "flagged_incorrect",
        correctionNote: "周五下午其实有课",
      });
      const confirmed = makeSubmission({
        memberId: self.id,
        confirmStatus: "confirmed",
        confirmedByMemberId: self.id,
        confirmedAt: new Date(),
      });
      harness.db.submissions.push(pending, flagged, confirmed);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .get("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .query({ confirmStatus: "flagged_incorrect" })
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].id).toBe(flagged.id);
      expect(res.body.data[0].confirmStatus).toBe("flagged_incorrect");
    });

    it("[正常] 不带过滤条件时返回调用者本人全部提交，最新一条（createdAt 最大）排最前", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);
      const older = makeSubmission({
        memberId: self.id,
        createdAt: new Date("2026-01-01T00:00:00Z"),
      });
      const newer = makeSubmission({
        memberId: self.id,
        createdAt: new Date("2026-06-01T00:00:00Z"),
      });
      harness.db.submissions.push(older, newer);

      const token = await issueToken(harness.jwtService, self.id);
      const res = await request(harness.app.getHttpServer())
        .get("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data.map((s: { id: string }) => s.id)).toEqual([newer.id, older.id]);
    });

    it("[异常，mutation 自证] 干事查询非本组/无代填资格成员的提交列表 → 403 FORBIDDEN_VISIBILITY，响应体不泄露目标成员任何提交数据", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      const other = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff, other);
      harness.db.submissions.push(makeSubmission({ memberId: other.id }));

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .get("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .query({ memberId: other.id });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
      expect(res.body.data).toBeUndefined();
    });

    it("[正常] 部长（DH+）查询任意成员的提交列表成功", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, target);
      const submission = makeSubmission({ memberId: target.id });
      harness.db.submissions.push(submission);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .query({ memberId: target.id })
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].id).toBe(submission.id);
    });

    it("[正常] 项目组长查询本组当前有效成员的提交列表成功（真实 ProjectMember 联表判定）", async () => {
      harness = await buildTestHarness();
      const projectLeader = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      harness.db.members.push(projectLeader, target);
      const scopeProjectId = randomUUID();
      harness.db.roleAssignments.push(
        makeRoleAssignment({
          memberId: projectLeader.id,
          roleType: "project_leader",
          scopeProjectId,
        }),
      );
      harness.db.projectMembers.push(
        makeProjectMember({ projectId: scopeProjectId, memberId: target.id }),
      );
      const submission = makeSubmission({ memberId: target.id });
      harness.db.submissions.push(submission);

      const token = await issueToken(harness.jwtService, projectLeader.id);
      const res = await request(harness.app.getHttpServer())
        .get("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .query({ memberId: target.id })
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].id).toBe(submission.id);
    });

    it("[异常] 项目组长查询非本组成员的提交列表 → 403 FORBIDDEN_VISIBILITY（真实联表判定：目标成员不在 ProjectMember 当前有效名单内）", async () => {
      harness = await buildTestHarness();
      const projectLeader = makeMember({ baseRole: "staff" });
      const outsider = makeMember({ baseRole: "staff" });
      harness.db.members.push(projectLeader, outsider);
      harness.db.roleAssignments.push(
        makeRoleAssignment({
          memberId: projectLeader.id,
          roleType: "project_leader",
          scopeProjectId: randomUUID(),
        }),
      );
      harness.db.submissions.push(makeSubmission({ memberId: outsider.id }));

      const token = await issueToken(harness.jwtService, projectLeader.id);
      const res = await request(harness.app.getHttpServer())
        .get("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .query({ memberId: outsider.id });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
    });

    it("[异常] confirmStatus 传非法枚举值 → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const self = makeMember();
      harness.db.members.push(self);
      const token = await issueToken(harness.jwtService, self.id);

      const res = await request(harness.app.getHttpServer())
        .get("/org/timetable/submissions")
        .set("Authorization", `Bearer ${token}`)
        .query({ confirmStatus: "not-a-real-status" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });

  // -------------------------------------------------------------------
  // C-INPUT（docs/17 波C 表格）：两个 `submissions/:id/...` 端点的 `:id` 此前
  // 零校验，非 UUID 字符串会被 `timetable.service.ts` 内部查询原样拼进 SQL
  // 触发 Postgres 22P02 500。
  // -------------------------------------------------------------------
  describe("C-INPUT：非 UUID 路径参数 → 400", () => {
    it("[PATCH /org/timetable/submissions/:id/confirm] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/org/timetable/submissions/not-a-uuid/confirm")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[PATCH /org/timetable/submissions/:id/flag-incorrect] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/org/timetable/submissions/not-a-uuid/flag-incorrect")
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });
});
