// `files.spec.ts` —《任务卡》C-4 判据①锚定测试全集，覆盖：
//   上传成功落盘+落库、超大拒、错 MIME 拒、伪装魔数拒、
//   下载鉴权（上传者200/有权成员200/无关干事403/不存在404/无JWT401）。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { FilesController } from "./files.controller";
import { FilesService } from "./files.service";
import { UploadedFile } from "./entities/uploaded-file.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { FakeFilesDb, makeFakeRepo } from "./test-support/fake-files-db";
import {
  validPngBuffer,
  validJpegBuffer,
  validWebpBuffer,
  validMp4Buffer,
  disguisedExeAsJpegBuffer,
} from "./test-support/sample-files";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

const TEST_JWT_SECRET = "files-spec-test-secret-not-for-production-9f2c";

interface TestHarness {
  app: INestApplication;
  db: FakeFilesDb;
  jwtService: JwtService;
  uploadDir: string;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeFilesDb();
  const redis = new RedisMock();
  // 每个用例独立的临时磁盘目录，测试互不干扰、结束后清理（见 `afterEach`）。
  const uploadDir = mkdtempSync(path.join(tmpdir(), "mediahub-c4-upload-test-"));
  process.env.UPLOAD_DIR = uploadDir;

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [FilesController],
    providers: [
      FilesService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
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
  return { app, db, jwtService, uploadDir };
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
    roleType: "equipment_manager",
    scopeProjectId: null,
    assignedByMemberId: randomUUID(),
    startedAt: new Date(),
    endedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as RoleAssignment;
}

function makeBorrowRecord(overrides: Partial<BorrowRecord> = {}): BorrowRecord {
  return {
    id: randomUUID(),
    equipmentId: randomUUID(),
    borrowerMemberId: overrides.borrowerMemberId ?? randomUUID(),
    relatedTaskId: null,
    requestedStartAt: new Date(),
    requestedEndAt: new Date(),
    approvedByMemberId: null,
    conditionPhotoAttachment: null,
    signatureAttachment: null,
    status: "picked_up",
    pickedUpAt: null,
    returnedAt: null,
    overdueReminderSentAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as BorrowRecord;
}

function makeTimetableSubmission(overrides: Partial<TimetableSubmission> = {}): TimetableSubmission {
  return {
    id: randomUUID(),
    memberId: overrides.memberId ?? randomUUID(),
    submitChannel: "bot_ocr",
    submittedByMemberId: overrides.memberId ?? randomUUID(),
    rawImageAttachment: null,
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

describe("FilesController（《任务卡》C-4 本地磁盘上传）", () => {
  let harness: TestHarness;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
      rmSync(harness.uploadDir, { recursive: true, force: true });
    }
    delete process.env.UPLOAD_DIR;
    delete process.env.UPLOAD_MAX_BYTES;
  });

  // -----------------------------------------------------------------------
  // POST /files
  // -----------------------------------------------------------------------
  describe("POST /files", () => {
    it("[正常] 上传合法 PNG 成功：返回 fileId+downloadUrl，落盘+落库", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/files")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", validPngBuffer(), { filename: "photo.png", contentType: "image/png" });

      expect(res.status).toBe(201);
      expect(res.body.fileId).toBeDefined();
      expect(res.body.downloadUrl).toBe(`/api/v1/files/${res.body.fileId}`);

      const dbRecord = harness.db.uploadedFiles.find((f) => f.id === res.body.fileId);
      expect(dbRecord).toBeDefined();
      expect(dbRecord?.originalName).toBe("photo.png");
      expect(dbRecord?.mimeType).toBe("image/png");
      expect(dbRecord?.uploaderMemberId).toBe(staff.id);
      // objectKey 不含原始文件名/个人信息——纯 uuid。
      expect(dbRecord?.objectKey).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );

      const diskPath = path.join(harness.uploadDir, dbRecord!.objectKey);
      expect(existsSync(diskPath)).toBe(true);
      expect(readFileSync(diskPath)).toEqual(validPngBuffer());
    });

    it("[正常] 合法 JPEG/WEBP/MP4 均通过魔数校验", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const cases: Array<[Buffer, string, string]> = [
        [validJpegBuffer(), "a.jpg", "image/jpeg"],
        [validWebpBuffer(), "a.webp", "image/webp"],
        [validMp4Buffer(), "a.mp4", "video/mp4"],
      ];
      for (const [buffer, filename, contentType] of cases) {
        const res = await request(harness.app.getHttpServer())
          .post("/files")
          .set("Authorization", `Bearer ${token}`)
          .attach("file", buffer, { filename, contentType });
        expect(res.status).toBe(201);
      }
    });

    it("[异常] 超过 UPLOAD_MAX_BYTES → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      process.env.UPLOAD_MAX_BYTES = "10"; // 10 字节上限，任何真实测试文件都超限
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/files")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", validPngBuffer(), { filename: "photo.png", contentType: "image/png" });

      expect([400, 413]).toContain(res.status);
      expect(harness.db.uploadedFiles).toHaveLength(0);
    });

    it("[异常] MIME 不在白名单（如 application/pdf） → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/files")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", Buffer.from("%PDF-1.4 fake pdf"), {
          filename: "doc.pdf",
          contentType: "application/pdf",
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
      expect(harness.db.uploadedFiles).toHaveLength(0);
    });

    it("[异常，判据②之一] 伪装魔数：.jpg 扩展名/image/jpeg 声明但真实字节是可执行文件 → 拒绝，不落盘不落库", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/files")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", disguisedExeAsJpegBuffer(), {
          filename: "totally-a-photo.jpg",
          contentType: "image/jpeg",
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
      expect(harness.db.uploadedFiles).toHaveLength(0);
    });

    it("[异常] 未带 token 上传 → 401 UNAUTHENTICATED", async () => {
      harness = await buildTestHarness();
      const res = await request(harness.app.getHttpServer())
        .post("/files")
        .attach("file", validPngBuffer(), { filename: "photo.png", contentType: "image/png" });

      expect(res.status).toBe(401);
    });
  });

  // -----------------------------------------------------------------------
  // GET /files/:id
  // -----------------------------------------------------------------------
  describe("GET /files/:id", () => {
    async function uploadAs(
      harnessRef: TestHarness,
      memberId: string,
    ): Promise<{ fileId: string }> {
      const token = await issueToken(harnessRef.jwtService, memberId);
      const res = await request(harnessRef.app.getHttpServer())
        .post("/files")
        .set("Authorization", `Bearer ${token}`)
        .attach("file", validPngBuffer(), { filename: "photo.png", contentType: "image/png" });
      return { fileId: res.body.fileId };
    }

    it("[正常] 上传者本人下载 → 200，字节内容一致", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const { fileId } = await uploadAs(harness, staff.id);

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/files/${fileId}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(Buffer.from(res.body).equals(validPngBuffer())).toBe(true);
    });

    it("[正常] 对关联 borrow_record 有权限的成员（DH+/+EM）下载 → 200", async () => {
      harness = await buildTestHarness();
      const uploader = makeMember({ baseRole: "staff" });
      const equipmentManager = makeMember({ baseRole: "staff" });
      harness.db.members.push(uploader, equipmentManager);
      harness.db.roleAssignments.push(
        makeRoleAssignment({ memberId: equipmentManager.id, roleType: "equipment_manager" }),
      );
      const { fileId } = await uploadAs(harness, uploader.id);
      const record = makeBorrowRecord({ borrowerMemberId: uploader.id });
      harness.db.borrowRecords.push(record);
      const fileRow = harness.db.uploadedFiles.find((f) => f.id === fileId)!;
      fileRow.entityType = "borrow_record";
      fileRow.entityId = record.id;

      const token = await issueToken(harness.jwtService, equipmentManager.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/files/${fileId}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
    });

    it("[异常，判据②之二] 无关干事下载他人未绑定文件 → 403 FORBIDDEN_VISIBILITY", async () => {
      harness = await buildTestHarness();
      const uploader = makeMember({ baseRole: "staff" });
      const bystander = makeMember({ baseRole: "staff" });
      harness.db.members.push(uploader, bystander);
      const { fileId } = await uploadAs(harness, uploader.id);

      const token = await issueToken(harness.jwtService, bystander.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/files/${fileId}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
    });

    it("[异常] 无关干事下载已绑定 borrow_record 但既非上传者也非借用人/管理员 → 403", async () => {
      harness = await buildTestHarness();
      const uploader = makeMember({ baseRole: "staff" });
      const borrower = makeMember({ baseRole: "staff" });
      const bystander = makeMember({ baseRole: "staff" });
      harness.db.members.push(uploader, borrower, bystander);
      const { fileId } = await uploadAs(harness, uploader.id);
      const record = makeBorrowRecord({ borrowerMemberId: borrower.id });
      harness.db.borrowRecords.push(record);
      const fileRow = harness.db.uploadedFiles.find((f) => f.id === fileId)!;
      fileRow.entityType = "borrow_record";
      fileRow.entityId = record.id;

      const token = await issueToken(harness.jwtService, bystander.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/files/${fileId}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
    });

    it("[正常] timetable_submission 归属人本人下载 → 200", async () => {
      harness = await buildTestHarness();
      const owner = makeMember({ baseRole: "staff" });
      const otherStaff = makeMember({ baseRole: "staff" });
      harness.db.members.push(owner, otherStaff);
      const { fileId } = await uploadAs(harness, otherStaff.id); // 部长代填场景：转发人≠归属人
      const submission = makeTimetableSubmission({ memberId: owner.id });
      harness.db.timetableSubmissions.push(submission);
      const fileRow = harness.db.uploadedFiles.find((f) => f.id === fileId)!;
      fileRow.entityType = "timetable_submission";
      fileRow.entityId = submission.id;

      const token = await issueToken(harness.jwtService, owner.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/files/${fileId}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
    });

    it("[异常] 不存在的 fileId → 404 NOT_FOUND", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get(`/files/${randomUUID()}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    });

    it("[异常] 未带 token 下载 → 401 UNAUTHENTICATED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const { fileId } = await uploadAs(harness, staff.id);

      const res = await request(harness.app.getHttpServer()).get(`/files/${fileId}`);

      expect(res.status).toBe(401);
    });

    it("[正常] badge 类型文件任意已登录成员可下载 → 200（公开展示信息）", async () => {
      harness = await buildTestHarness();
      const uploader = makeMember({ baseRole: "department_head" });
      const anyStaff = makeMember({ baseRole: "staff" });
      harness.db.members.push(uploader, anyStaff);
      const { fileId } = await uploadAs(harness, uploader.id);
      const fileRow = harness.db.uploadedFiles.find((f) => f.id === fileId)!;
      fileRow.entityType = "badge";
      fileRow.entityId = randomUUID();

      const token = await issueToken(harness.jwtService, anyStaff.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/files/${fileId}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
    });

    it("[异常] recruitment_application 类型文件非 DH+ 成员下载 → 403", async () => {
      harness = await buildTestHarness();
      const uploader = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(uploader, staff);
      const { fileId } = await uploadAs(harness, uploader.id);
      const fileRow = harness.db.uploadedFiles.find((f) => f.id === fileId)!;
      fileRow.entityType = "recruitment_application";
      fileRow.entityId = randomUUID();

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/files/${fileId}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
    });

    // G62 次问题：landing hero 图片 admin 预览 403 修复——见
    // `files.service.ts` `canDownload()` `landing_hero` 分支、
    // `../landing/landing.service.ts` `updateContent()` 的 `bindToEntity()`
    // 调用。判据同 `../landing/landing.controller.ts` 整个模块
    // `@VisibilityScope("IC")`（chair/instructor 恒可见，非上传者亦可）。
    it("[正常，G62次问题修复] landing_hero 类型文件：非上传者的指导老师（IC）预览 → 200", async () => {
      harness = await buildTestHarness();
      const chair = makeMember({ baseRole: "chair" });
      const instructor = makeMember({ baseRole: "instructor" });
      harness.db.members.push(chair, instructor);
      const { fileId } = await uploadAs(harness, chair.id);
      const fileRow = harness.db.uploadedFiles.find((f) => f.id === fileId)!;
      fileRow.entityType = "landing_hero";
      fileRow.entityId = randomUUID();

      const token = await issueToken(harness.jwtService, instructor.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/files/${fileId}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
    });

    it("[异常] landing_hero 类型文件：非 IC 角色（部长/干事）预览 → 403 FORBIDDEN_VISIBILITY，不放宽成任意成员可下载", async () => {
      harness = await buildTestHarness();
      const chair = makeMember({ baseRole: "chair" });
      const departmentHead = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(chair, departmentHead, staff);
      const { fileId } = await uploadAs(harness, chair.id);
      const fileRow = harness.db.uploadedFiles.find((f) => f.id === fileId)!;
      fileRow.entityType = "landing_hero";
      fileRow.entityId = randomUUID();

      for (const bystander of [departmentHead, staff]) {
        const token = await issueToken(harness.jwtService, bystander.id);
        const res = await request(harness.app.getHttpServer())
          .get(`/files/${fileId}`)
          .set("Authorization", `Bearer ${token}`);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
      }
    });
  });

  // -------------------------------------------------------------------
  // C-INPUT（docs/17 波C 表格）：`GET /files/:id` 此前零校验，非 UUID 字符串
  // 会被 `files.service.ts` 内部查询原样拼进 SQL 触发 Postgres 22P02 500。
  // -------------------------------------------------------------------
  describe("C-INPUT：GET /files/:id 非 UUID → 400", () => {
    it("[异常] 非 UUID 的 :id → 400 VALIDATION_FAILED（不是 500）", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/files/not-a-uuid")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });
});
