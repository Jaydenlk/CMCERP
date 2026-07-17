// `equipment.spec.ts` — 《任务卡》T18 step4/验证命令，覆盖《接口》§3.5 表格
// 全部 11 个端点的正常/异常测试要点，另加 approve/reject 后 `ApprovalRecord`
// 落库断言（step4 第2句）。
//
// 用例与表格行号对应关系见每个 `describe()` 标题前缀 `[3.5-N]`：
//   [3.5-1]  GET  /equipment/categories
//   [3.5-2]  PATCH /equipment/categories/:id
//   [3.5-3]  GET  /equipment
//   [3.5-4]  POST /equipment
//   [3.5-5]  PATCH /equipment/:id
//   [3.5-6]  POST /equipment/borrow-records
//   [3.5-7]  POST /equipment/borrow-records/:id/approve
//   [3.5-8]  POST /equipment/borrow-records/:id/reject
//   [3.5-9]  POST /equipment/borrow-records/:id/pickup
//   [3.5-10] POST /equipment/borrow-records/:id/return
//   [3.5-11] GET  /equipment/borrow-records
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { EquipmentController } from "./equipment.controller";
import { EquipmentService } from "./equipment.service";
import { EquipmentCategory } from "./entities/equipment-category.entity";
import { Equipment } from "./entities/equipment.entity";
import { BorrowRecord } from "./entities/borrow-record.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { FakeEquipmentDb, makeFakeRepo } from "./test-support/fake-equipment-db";
import { ApprovalRecord } from "../approval/entities/approval-record.entity";
import { ApprovalService } from "../approval/approval.service";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

// 集成合并（integration/wave7）补充：fin6 给 `ApprovalService` 构造函数新增
// 注入真实 `EscalationService`（48h 超时升级对接，见
// `../approval/approval.service.ts`），本 harness 直接实例化 `ApprovalService`
// 需装配其完整依赖面（同 `../approval/approval.spec.ts` 既有手法）。
// equipment 的 approve/reject 只调用 `ApprovalService.create()`，不触达
// `escalationService`，这里纯粹是满足 DI 编译期依赖，不改变任何业务断言。
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { Task } from "../task/entities/task.entity";
import { TaskType } from "../task/entities/task-type.entity";
import { NotificationRule } from "../notification/entities/notification-rule.entity";
import { NotificationRecord } from "../notification/entities/notification-record.entity";
import { EscalationRecord } from "../notification/entities/escalation-record.entity";
import { EscalationService } from "../notification/escalation/escalation.service";
import { NotificationService } from "../notification/notification.service";
import { RulesEngineService } from "../notification/rules-engine/rules-engine.service";
import { QuietHoursService } from "../notification/quiet-hours/quiet-hours.service";
import { DailyDigestBufferService } from "../notification/quiet-hours/daily-digest-buffer.service";
import { IM_CHANNEL_REGISTRY } from "../notification/channels/im-channel.registry";
import { notificationDeliveryTestProviders } from "../notification/test-support/notification-delivery-test.providers";
// C-4（docs/17 §2 波C）补充：`EquipmentService` 现注入真实 `FilesService`
// （`conditionPhotoAttachment` fileId 存在性校验），需装配其完整依赖面
// （`UploadedFile`/`BorrowRecord`——后者复用同一 fake 表，与
// `TimetableSubmission` 空表，见 `test-support/fake-equipment-db.ts` 头部
// 注释）。
import { FilesService } from "../files/files.service";
import { UploadedFile } from "../files/entities/uploaded-file.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";

const TEST_JWT_SECRET = "equipment-spec-test-secret-not-for-production-32c";

interface TestHarness {
  app: INestApplication;
  db: FakeEquipmentDb;
  jwtService: JwtService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeEquipmentDb();
  const redis = new RedisMock();

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [EquipmentController],
    providers: [
      EquipmentService,
      ApprovalService,
      // 集成合并（integration/wave7）补充：见文件头注释——`ApprovalService`
      // 现需要真实 `EscalationService` 完整依赖面（非 mock）。
      EscalationService,
      NotificationService,
      RulesEngineService,
      QuietHoursService,
      DailyDigestBufferService,
      // C-4 补充：真实 `FilesService`（不 mock，`assertFileExists()` 的存在性
      // 校验逻辑本身就是本卡待验证的行为，见文件头注释）。
      FilesService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: IM_CHANNEL_REGISTRY, useValue: { feishu: undefined } },
      ...notificationDeliveryTestProviders(),
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
      { provide: getRepositoryToken(EquipmentCategory), useValue: makeFakeRepo(db.equipmentCategories) },
      { provide: getRepositoryToken(Equipment), useValue: makeFakeRepo(db.equipment) },
      { provide: getRepositoryToken(BorrowRecord), useValue: makeFakeRepo(db.borrowRecords) },
      { provide: getRepositoryToken(ApprovalRecord), useValue: makeFakeRepo(db.approvalRecords) },
      { provide: getRepositoryToken(ImAccountBinding), useValue: makeFakeRepo(db.imAccountBindings) },
      { provide: getRepositoryToken(Task), useValue: makeFakeRepo(db.tasks) },
      { provide: getRepositoryToken(TaskType), useValue: makeFakeRepo(db.taskTypes) },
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
      // C-4 补充：`FilesService` 完整依赖面。
      { provide: getRepositoryToken(UploadedFile), useValue: makeFakeRepo(db.uploadedFiles) },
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

function makeCategory(overrides: Partial<EquipmentCategory> = {}): EquipmentCategory {
  return {
    id: randomUUID(),
    name: `类别-${randomUUID().slice(0, 6)}`,
    tier: "low_value",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as EquipmentCategory;
}

function makeEquipment(overrides: Partial<Equipment> = {}): Equipment {
  return {
    id: randomUUID(),
    assetNo: `EQ-${randomUUID().slice(0, 6)}`,
    categoryId: overrides.categoryId ?? randomUUID(),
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
    status: "pending_approval",
    pickedUpAt: null,
    returnedAt: null,
    overdueReminderSentAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as BorrowRecord;
}

/**
 * C-4 补充：`conditionPhotoAttachment`/高价值设备场景测试固件——数组元素
 * 现在必须是真实存在的 `uploaded_files.id`（`FilesService.assertFileExists()`
 * 校验，见 `equipment.service.ts` `createBorrowRecord()`/`pickupBorrowRecord()`），
 * 不能再用任意字符串占位。本 helper 直接往 `harness.db.uploadedFiles` 塞一条
 * 记录并返回其 id，供测试用例引用。
 */
function makeUploadedFile(overrides: Partial<UploadedFile> = {}): UploadedFile {
  return {
    id: randomUUID(),
    objectKey: randomUUID(),
    originalName: "photo.png",
    mimeType: "image/png",
    sizeBytes: 1024,
    uploaderMemberId: overrides.uploaderMemberId ?? randomUUID(),
    entityType: null,
    entityId: null,
    createdAt: new Date(),
    ...overrides,
  } as UploadedFile;
}

describe("EquipmentController (e2e-lite)", () => {
  let harness: TestHarness;

  beforeEach(async () => {
    harness = await buildTestHarness();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  // -------------------------------------------------------------------
  // [3.5-1] GET /equipment/categories
  // -------------------------------------------------------------------
  describe("[3.5-1] GET /equipment/categories", () => {
    it("已登录成员查询类别列表成功", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      harness.db.equipmentCategories.push(makeCategory({ name: "稳定器云台" }));
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/equipment/categories")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].name).toBe("稳定器云台");
    });

    it("未带 token 返回 401", async () => {
      const res = await request(harness.app.getHttpServer()).get("/equipment/categories");
      expect(res.status).toBe(401);
    });
  });

  // -------------------------------------------------------------------
  // [G8] POST /equipment/categories（docs/14 §4 缺口台账，《接口》§3.5
  // 原表格未登记，权限门照抄同表"分级调整"行既有写操作角色门）
  // -------------------------------------------------------------------
  describe("[G8] POST /equipment/categories", () => {
    it("器材管理员创建新类别成功", async () => {
      const em = makeMember({ baseRole: "staff" });
      harness.db.members.push(em);
      harness.db.roleAssignments.push(makeRoleAssignment({ memberId: em.id }));
      const token = await issueToken(harness.jwtService, em.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/categories")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "无人机", tier: "high_value" });

      expect(res.status).toBe(201);
      expect(res.body.category.name).toBe("无人机");
      expect(res.body.category.tier).toBe("high_value");
    });

    it("DH+ 创建新类别成功（精确状态码与响应体）", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/categories")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "三脚架", tier: "low_value" });

      expect(res.status).toBe(201);
      expect(res.body.category.name).toBe("三脚架");
      expect(res.body.category.tier).toBe("low_value");
      const stored = harness.db.equipmentCategories.find((c) => c.id === res.body.category.id);
      expect(stored).toBeDefined();
    });

    it("重名类别 → VALIDATION_FAILED（名称唯一）", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      harness.db.equipmentCategories.push(makeCategory({ name: "机身" }));
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/categories")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "机身", tier: "high_value" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("干事（无器材管理员角色）创建类别 → 403 FORBIDDEN_ROLE（越权）", async () => {
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/categories")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "灯光", tier: "low_value" });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
    });

    it("空名称 → VALIDATION_FAILED（DTO 校验）", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/categories")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "", tier: "low_value" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("未带 token 返回 401（非 404，验证真 boot 路由已装配）", async () => {
      const res = await request(harness.app.getHttpServer())
        .post("/equipment/categories")
        .send({ name: "麦克风", tier: "low_value" });
      expect(res.status).toBe(401);
    });
  });

  // -------------------------------------------------------------------
  // [3.5-2] PATCH /equipment/categories/:id
  // -------------------------------------------------------------------
  describe("[3.5-2] PATCH /equipment/categories/:id", () => {
    it("DH+/器材管理员调整分级成功", async () => {
      const em = makeMember({ baseRole: "staff" });
      harness.db.members.push(em);
      harness.db.roleAssignments.push(makeRoleAssignment({ memberId: em.id }));
      const category = makeCategory({ tier: "low_value" });
      harness.db.equipmentCategories.push(category);
      const token = await issueToken(harness.jwtService, em.id);

      const res = await request(harness.app.getHttpServer())
        .patch(`/equipment/categories/${category.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ tier: "high_value" });

      expect(res.status).toBe(200);
      expect(res.body.category.tier).toBe("high_value");
    });

    it("干事（无器材管理员角色）调整分级 → 403", async () => {
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const category = makeCategory();
      harness.db.equipmentCategories.push(category);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .patch(`/equipment/categories/${category.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ tier: "high_value" });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
    });
  });

  // -------------------------------------------------------------------
  // [3.5-3] GET /equipment
  // -------------------------------------------------------------------
  describe("[3.5-3] GET /equipment", () => {
    it("已登录成员查询设备列表并按 status 筛选成功", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const category = makeCategory();
      harness.db.equipmentCategories.push(category);
      harness.db.equipment.push(
        makeEquipment({ categoryId: category.id, status: "available" }),
        makeEquipment({ categoryId: category.id, status: "borrowed" }),
      );
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/equipment")
        .query({ status: "available" })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].status).toBe("available");
      expect(res.body.meta.total).toBe(1);
    });
  });

  // -------------------------------------------------------------------
  // [3.5-4] POST /equipment
  // -------------------------------------------------------------------
  describe("[3.5-4] POST /equipment", () => {
    it("器材管理员创建设备成功", async () => {
      const em = makeMember();
      harness.db.members.push(em);
      harness.db.roleAssignments.push(makeRoleAssignment({ memberId: em.id }));
      const category = makeCategory();
      harness.db.equipmentCategories.push(category);
      const token = await issueToken(harness.jwtService, em.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment")
        .set("Authorization", `Bearer ${token}`)
        .send({ categoryId: category.id, name: "佳能R5" });

      expect(res.status).toBe(201);
      expect(res.body.equipment.status).toBe("available");
      expect(res.body.equipment.assetNo).toBeTruthy();
    });

    it("干事（无权限）创建设备 → 403", async () => {
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const category = makeCategory();
      harness.db.equipmentCategories.push(category);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment")
        .set("Authorization", `Bearer ${token}`)
        .send({ categoryId: category.id, name: "佳能R5" });

      expect(res.status).toBe(403);
    });
  });

  // -------------------------------------------------------------------
  // [3.5-5] PATCH /equipment/:id
  // -------------------------------------------------------------------
  describe("[3.5-5] PATCH /equipment/:id", () => {
    it("DH+ 合法状态迁移成功（available -> maintenance）", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const category = makeCategory();
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id, status: "available" });
      harness.db.equipment.push(equipment);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .patch(`/equipment/${equipment.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ status: "maintenance" });

      expect(res.status).toBe(200);
      expect(res.body.equipment.status).toBe("maintenance");
    });

    it("非法状态迁移（retired -> available）→ 409", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const category = makeCategory();
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id, status: "retired" });
      harness.db.equipment.push(equipment);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .patch(`/equipment/${equipment.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ status: "available" });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });
  });

  // -------------------------------------------------------------------
  // [3.5-6] POST /equipment/borrow-records
  // -------------------------------------------------------------------
  describe("[3.5-6] POST /equipment/borrow-records", () => {
    it("低价值设备提交后直接 status='picked_up'（一键借还免审批）", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const category = makeCategory({ tier: "low_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id, status: "available" });
      harness.db.equipment.push(equipment);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/borrow-records")
        .set("Authorization", `Bearer ${token}`)
        .send({
          equipmentId: equipment.id,
          requestedStartAt: "2026-08-01T09:00:00.000Z",
          requestedEndAt: "2026-08-01T11:00:00.000Z",
        });

      expect(res.status).toBe(201);
      expect(res.body.borrowRecord.status).toBe("picked_up");
      const updatedEquipment = harness.db.equipment.find((e) => e.id === equipment.id);
      expect(updatedEquipment?.status).toBe("borrowed");
    });

    it("高价值设备提交后 status='pending_approval'", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const category = makeCategory({ tier: "high_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id, status: "available" });
      harness.db.equipment.push(equipment);
      const uploadedPhoto = makeUploadedFile({ uploaderMemberId: staff.id });
      harness.db.uploadedFiles.push(uploadedPhoto);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/borrow-records")
        .set("Authorization", `Bearer ${token}`)
        .send({
          equipmentId: equipment.id,
          requestedStartAt: "2026-08-01T09:00:00.000Z",
          requestedEndAt: "2026-08-01T11:00:00.000Z",
          conditionPhotoAttachment: [uploadedPhoto.id],
          signatureAttachment: ["https://example.com/sig.jpg"],
        });

      expect(res.status).toBe(201);
      expect(res.body.borrowRecord.status).toBe("pending_approval");
    });

    it("conditionPhotoAttachment 引用不存在的 fileId → 404 NOT_FOUND（C-4 新增校验）", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const category = makeCategory({ tier: "high_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id, status: "available" });
      harness.db.equipment.push(equipment);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/borrow-records")
        .set("Authorization", `Bearer ${token}`)
        .send({
          equipmentId: equipment.id,
          requestedStartAt: "2026-08-01T09:00:00.000Z",
          requestedEndAt: "2026-08-01T11:00:00.000Z",
          conditionPhotoAttachment: [randomUUID()],
          signatureAttachment: ["https://example.com/sig.jpg"],
        });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    });

    it("高价值设备缺照片/签字 → VALIDATION_FAILED", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const category = makeCategory({ tier: "high_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id, status: "available" });
      harness.db.equipment.push(equipment);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/borrow-records")
        .set("Authorization", `Bearer ${token}`)
        .send({
          equipmentId: equipment.id,
          requestedStartAt: "2026-08-01T09:00:00.000Z",
          requestedEndAt: "2026-08-01T11:00:00.000Z",
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("同一设备同一时段已存在 pending_approval 记录时再次提交 → 409 RESOURCE_CONFLICT（提交阶段拦截，非审批阶段）", async () => {
      const staff = makeMember();
      const otherStaff = makeMember();
      harness.db.members.push(staff, otherStaff);
      const category = makeCategory({ tier: "high_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id, status: "available" });
      harness.db.equipment.push(equipment);
      harness.db.borrowRecords.push(
        makeBorrowRecord({
          equipmentId: equipment.id,
          borrowerMemberId: otherStaff.id,
          status: "pending_approval",
          requestedStartAt: new Date("2026-08-01T09:00:00.000Z"),
          requestedEndAt: new Date("2026-08-01T11:00:00.000Z"),
        }),
      );
      const uploadedPhoto = makeUploadedFile({ uploaderMemberId: staff.id });
      harness.db.uploadedFiles.push(uploadedPhoto);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/borrow-records")
        .set("Authorization", `Bearer ${token}`)
        .send({
          equipmentId: equipment.id,
          requestedStartAt: "2026-08-01T10:00:00.000Z",
          requestedEndAt: "2026-08-01T12:00:00.000Z",
          conditionPhotoAttachment: [uploadedPhoto.id],
          signatureAttachment: ["https://example.com/sig.jpg"],
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("RESOURCE_CONFLICT");
    });
  });

  // -------------------------------------------------------------------
  // [3.5-7] POST /equipment/borrow-records/:id/approve
  // -------------------------------------------------------------------
  describe("[3.5-7] POST /equipment/borrow-records/:id/approve", () => {
    it("高价值设备审批通过，status='approved'，且生成对应 ApprovalRecord", async () => {
      const em = makeMember();
      harness.db.members.push(em);
      harness.db.roleAssignments.push(makeRoleAssignment({ memberId: em.id }));
      const category = makeCategory({ tier: "high_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id });
      harness.db.equipment.push(equipment);
      const record = makeBorrowRecord({ equipmentId: equipment.id, status: "pending_approval" });
      harness.db.borrowRecords.push(record);
      const token = await issueToken(harness.jwtService, em.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/equipment/borrow-records/${record.id}/approve`)
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(201);
      expect(res.body.borrowRecord.status).toBe("approved");

      const approval = harness.db.approvalRecords.find((a) => a.subjectId === record.id);
      expect(approval).toBeDefined();
      expect(approval?.subjectType).toBe("equipment_borrow");
      expect(approval?.reviewRound).toBe("sole_by_equipment_manager_or_department_head");
      expect(approval?.decision).toBe("approved");
    });

    it("低价值设备（无需审批）调用此接口 → BUSINESS_RULE_REJECTED", async () => {
      const em = makeMember();
      harness.db.members.push(em);
      harness.db.roleAssignments.push(makeRoleAssignment({ memberId: em.id }));
      const category = makeCategory({ tier: "low_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id });
      harness.db.equipment.push(equipment);
      const record = makeBorrowRecord({ equipmentId: equipment.id, status: "picked_up" });
      harness.db.borrowRecords.push(record);
      const token = await issueToken(harness.jwtService, em.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/equipment/borrow-records/${record.id}/approve`)
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("BUSINESS_RULE_REJECTED");
    });
  });

  // -------------------------------------------------------------------
  // [3.5-8] POST /equipment/borrow-records/:id/reject
  // -------------------------------------------------------------------
  describe("[3.5-8] POST /equipment/borrow-records/:id/reject", () => {
    it("驳回后终态 rejected，且生成对应 ApprovalRecord(decision='rejected')", async () => {
      const em = makeMember();
      harness.db.members.push(em);
      harness.db.roleAssignments.push(makeRoleAssignment({ memberId: em.id }));
      const category = makeCategory({ tier: "high_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id });
      harness.db.equipment.push(equipment);
      const record = makeBorrowRecord({ equipmentId: equipment.id, status: "pending_approval" });
      harness.db.borrowRecords.push(record);
      const token = await issueToken(harness.jwtService, em.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/equipment/borrow-records/${record.id}/reject`)
        .set("Authorization", `Bearer ${token}`)
        .send({ reason: "设备已损坏，暂不可借" });

      expect(res.status).toBe(201);
      expect(res.body.borrowRecord.status).toBe("rejected");

      const approval = harness.db.approvalRecords.find((a) => a.subjectId === record.id);
      expect(approval).toBeDefined();
      expect(approval?.decision).toBe("rejected");
      expect(approval?.comment).toBe("设备已损坏，暂不可借");
    });
  });

  // -------------------------------------------------------------------
  // [3.5-9] POST /equipment/borrow-records/:id/pickup
  // -------------------------------------------------------------------
  describe("[3.5-9] POST /equipment/borrow-records/:id/pickup", () => {
    it("领用确认成功，Equipment.status 联动 borrowed", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const category = makeCategory({ tier: "high_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id, status: "available" });
      harness.db.equipment.push(equipment);
      const record = makeBorrowRecord({
        equipmentId: equipment.id,
        borrowerMemberId: staff.id,
        status: "approved",
        conditionPhotoAttachment: ["https://example.com/photo.jpg"],
        signatureAttachment: ["https://example.com/sig.jpg"],
      });
      harness.db.borrowRecords.push(record);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/equipment/borrow-records/${record.id}/pickup`)
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(201);
      expect(res.body.borrowRecord.status).toBe("picked_up");
      const updatedEquipment = harness.db.equipment.find((e) => e.id === equipment.id);
      expect(updatedEquipment?.status).toBe("borrowed");
    });

    it("未经审批（pending_approval）直接领用 → 409", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const category = makeCategory({ tier: "high_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id, status: "available" });
      harness.db.equipment.push(equipment);
      const record = makeBorrowRecord({
        equipmentId: equipment.id,
        borrowerMemberId: staff.id,
        status: "pending_approval",
      });
      harness.db.borrowRecords.push(record);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/equipment/borrow-records/${record.id}/pickup`)
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(409);
    });
  });

  // -------------------------------------------------------------------
  // [3.5-10] POST /equipment/borrow-records/:id/return
  // -------------------------------------------------------------------
  describe("[3.5-10] POST /equipment/borrow-records/:id/return", () => {
    it("归还确认成功，Equipment.status 回 available", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const category = makeCategory({ tier: "low_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id, status: "borrowed" });
      harness.db.equipment.push(equipment);
      const record = makeBorrowRecord({
        equipmentId: equipment.id,
        borrowerMemberId: staff.id,
        status: "picked_up",
      });
      harness.db.borrowRecords.push(record);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/equipment/borrow-records/${record.id}/return`)
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(201);
      expect(res.body.borrowRecord.status).toBe("returned");
      const updatedEquipment = harness.db.equipment.find((e) => e.id === equipment.id);
      expect(updatedEquipment?.status).toBe("available");
    });

    it("逾期归还（overdue -> returned）成功", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const category = makeCategory({ tier: "low_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id, status: "borrowed" });
      harness.db.equipment.push(equipment);
      const record = makeBorrowRecord({
        equipmentId: equipment.id,
        borrowerMemberId: staff.id,
        status: "overdue",
        overdueReminderSentAt: new Date("2026-08-02T00:00:00.000Z"),
      });
      harness.db.borrowRecords.push(record);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/equipment/borrow-records/${record.id}/return`)
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(201);
      expect(res.body.borrowRecord.status).toBe("returned");
    });

    it("非本人也非DH+/器材管理员归还他人记录 → 403", async () => {
      const staff = makeMember();
      const otherStaff = makeMember();
      harness.db.members.push(staff, otherStaff);
      const category = makeCategory({ tier: "low_value" });
      harness.db.equipmentCategories.push(category);
      const equipment = makeEquipment({ categoryId: category.id, status: "borrowed" });
      harness.db.equipment.push(equipment);
      const record = makeBorrowRecord({
        equipmentId: equipment.id,
        borrowerMemberId: otherStaff.id,
        status: "picked_up",
      });
      harness.db.borrowRecords.push(record);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/equipment/borrow-records/${record.id}/return`)
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(403);
    });
  });

  // -------------------------------------------------------------------
  // [3.5-11] GET /equipment/borrow-records
  // -------------------------------------------------------------------
  describe("[3.5-11] GET /equipment/borrow-records", () => {
    it("器材管理员查看全部借还记录成功", async () => {
      const em = makeMember();
      harness.db.members.push(em);
      harness.db.roleAssignments.push(makeRoleAssignment({ memberId: em.id }));
      const otherStaff = makeMember();
      harness.db.members.push(otherStaff);
      harness.db.borrowRecords.push(
        makeBorrowRecord({ borrowerMemberId: otherStaff.id }),
        makeBorrowRecord({ borrowerMemberId: em.id }),
      );
      const token = await issueToken(harness.jwtService, em.id);

      const res = await request(harness.app.getHttpServer())
        .get("/equipment/borrow-records")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(2);
    });

    it("干事查他人借还记录（借 borrowerId query 试图越权）→ 403", async () => {
      const staff = makeMember();
      const otherStaff = makeMember();
      harness.db.members.push(staff, otherStaff);
      harness.db.borrowRecords.push(makeBorrowRecord({ borrowerMemberId: otherStaff.id }));
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/equipment/borrow-records")
        .query({ borrowerId: otherStaff.id })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
    });

    it("干事查询自己的借还记录成功（不传 borrowerId，按 self 过滤）", async () => {
      const staff = makeMember();
      const otherStaff = makeMember();
      harness.db.members.push(staff, otherStaff);
      harness.db.borrowRecords.push(
        makeBorrowRecord({ borrowerMemberId: staff.id }),
        makeBorrowRecord({ borrowerMemberId: otherStaff.id }),
      );
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/equipment/borrow-records")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].borrowerMemberId).toBe(staff.id);
    });
  });

  // -------------------------------------------------------------------
  // [G10] GET /equipment/approvals（docs/14 §4 缺口台账——借还审批队列
  // 聚合分页修复，>100 台设备不漏拉）
  // -------------------------------------------------------------------
  describe("[G10] GET /equipment/approvals", () => {
    it("设备总数超过 MAX_PAGE_SIZE(100) 时，聚合结果仍包含超出 100 之外的设备详情（不漏拉）", async () => {
      const em = makeMember({ baseRole: "staff" });
      harness.db.members.push(em);
      harness.db.roleAssignments.push(makeRoleAssignment({ memberId: em.id }));
      const category = makeCategory({ tier: "low_value" });
      harness.db.equipmentCategories.push(category);

      // 造 105 台设备（> MAX_PAGE_SIZE=100），最后一台（第105台）是本次断言
      // 焦点——若聚合逻辑仍受限于 `GET /equipment?pageSize=100` 的单页截断，
      // 这台会在 equipmentById map 里查不到，join 结果 equipment 字段为 null。
      const allEquipment = Array.from({ length: 105 }, (_, i) =>
        makeEquipment({ categoryId: category.id, name: `设备-${i + 1}` }),
      );
      harness.db.equipment.push(...allEquipment);
      const overflowEquipment = allEquipment[104]!; // 第105台，超出100的部分

      const record = makeBorrowRecord({
        equipmentId: overflowEquipment.id,
        borrowerMemberId: em.id,
        status: "pending_approval",
      });
      harness.db.borrowRecords.push(record);

      const token = await issueToken(harness.jwtService, em.id);
      const res = await request(harness.app.getHttpServer())
        .get("/equipment/approvals")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      const joined = res.body.data[0];
      expect(joined.record.id).toBe(record.id);
      // 核心断言：超出 100 的第105台设备详情必须真实 join 上，不能是 null。
      expect(joined.equipment).not.toBeNull();
      expect(joined.equipment.id).toBe(overflowEquipment.id);
      expect(joined.equipment.name).toBe("设备-105");
      expect(joined.category.id).toBe(category.id);
    });

    it("只返回 pending_approval 状态的借还记录（其余状态不进队列）", async () => {
      const em = makeMember({ baseRole: "staff" });
      harness.db.members.push(em);
      harness.db.roleAssignments.push(makeRoleAssignment({ memberId: em.id }));
      const equipment = makeEquipment();
      harness.db.equipment.push(equipment);
      harness.db.borrowRecords.push(
        makeBorrowRecord({ equipmentId: equipment.id, status: "pending_approval" }),
        makeBorrowRecord({ equipmentId: equipment.id, status: "approved" }),
        makeBorrowRecord({ equipmentId: equipment.id, status: "returned" }),
      );
      const token = await issueToken(harness.jwtService, em.id);

      const res = await request(harness.app.getHttpServer())
        .get("/equipment/approvals")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].record.status).toBe("pending_approval");
    });

    it("干事（非 DH/IC/+EM）访问审批队列聚合 → 403", async () => {
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/equipment/approvals")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
    });

    it("未带 token 返回 401（非 404，验证真 boot 路由已装配）", async () => {
      const res = await request(harness.app.getHttpServer()).get("/equipment/approvals");
      expect(res.status).toBe(401);
    });
  });

  // -------------------------------------------------------------------
  // C-INPUT（docs/17 波C 表格）：6 处 `:id` 形态路径参数此前零校验，非 UUID
  // 字符串会被 `equipment.service.ts` 内部查询原样拼进 SQL 触发 Postgres
  // 22P02 500。
  // -------------------------------------------------------------------
  describe("C-INPUT：非 UUID 路径参数 → 400", () => {
    it("[PATCH /equipment/categories/:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/equipment/categories/not-a-uuid")
        .set("Authorization", `Bearer ${token}`)
        .send({ tier: "high_value" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[PATCH /equipment/:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/equipment/not-a-uuid")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "改名" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /equipment/borrow-records/:id/approve] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/borrow-records/not-a-uuid/approve")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /equipment/borrow-records/:id/reject] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/borrow-records/not-a-uuid/reject")
        .set("Authorization", `Bearer ${token}`)
        .send({ reason: "设备维护中" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /equipment/borrow-records/:id/pickup] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/borrow-records/not-a-uuid/pickup")
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /equipment/borrow-records/:id/return] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/equipment/borrow-records/not-a-uuid/return")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });
});
