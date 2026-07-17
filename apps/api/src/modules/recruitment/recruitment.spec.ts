// `recruitment.spec.ts` — 《任务卡》T39 step4/验证命令，覆盖《接口》§3.11
// 表格全部 6 个 REST 端点的正常/异常测试要点，另加同步链路
// （`syncFromFeishu()`）与去重合并成功/重复合并 409 两条专项用例。
// G42（docs/23 §5 后端缺口）新增 `GET /invite-codes/:id/usage-records`。
//
// 用例与表格行号对应关系见每个 `describe()` 标题前缀 `[3.11-N]`：
//   [3.11-1] GET   /recruitment/applications
//   [3.11-2] POST  /recruitment/applications/:id/review
//   [3.11-3] POST  /recruitment/applications/:id/merge
//   [3.11-4] POST  /invite-codes
//   [3.11-5] GET   /invite-codes
//   [3.11-6] PATCH /invite-codes/:id/revoke
//   [G42]    GET   /invite-codes/:id/usage-records
//   [sync]   syncFromFeishu()（非 REST 端点，飞书表单只读同步）
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { RecruitmentController } from "./recruitment.controller";
import { RecruitmentService } from "./recruitment.service";
import { RecruitmentApplication } from "./entities/recruitment-application.entity";
import { InviteCode } from "../auth/entities/invite-code.entity";
import { InviteCodeUsageRecord } from "../auth/entities/invite-code-usage-record.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { FakeRecruitmentDb, makeFakeRepo } from "./test-support/fake-recruitment-db";
import { ApprovalRecord } from "../approval/entities/approval-record.entity";
import { ApprovalService } from "../approval/approval.service";
import { FEISHU_FORM_SYNC_PROVIDER } from "./sync/feishu-form-sync.provider.interface";
import { FixtureFeishuFormSyncProvider } from "./sync/fixture.provider";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { Task } from "../task/entities/task.entity";
import { TaskType } from "../task/entities/task-type.entity";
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

const TEST_JWT_SECRET = "recruitment-spec-test-secret-not-for-production-32c";

interface TestHarness {
  app: INestApplication;
  db: FakeRecruitmentDb;
  jwtService: JwtService;
  recruitmentService: RecruitmentService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeRecruitmentDb();
  const redis = new RedisMock();

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [RecruitmentController],
    providers: [
      RecruitmentService,
      { provide: FEISHU_FORM_SYNC_PROVIDER, useClass: FixtureFeishuFormSyncProvider },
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
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: IM_CHANNEL_REGISTRY, useValue: { feishu: undefined } },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
      { provide: getRepositoryToken(InviteCode), useValue: makeFakeRepo(db.inviteCodes) },
      {
        provide: getRepositoryToken(InviteCodeUsageRecord),
        useValue: makeFakeRepo(db.inviteCodeUsageRecords),
      },
      {
        provide: getRepositoryToken(RecruitmentApplication),
        useValue: makeFakeRepo(db.recruitmentApplications),
      },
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
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  const recruitmentService = moduleRef.get(RecruitmentService);
  return { app, db, jwtService, recruitmentService };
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

function makeApplication(overrides: Partial<RecruitmentApplication> = {}): RecruitmentApplication {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    feishuFormRecordId: `feishu-rec-${id.slice(0, 8)}`,
    name: "新生测试",
    phone: "13900000001",
    email: "test@example.com",
    photoAttachment: ["https://fixture.local/photo.jpg"],
    signatureAttachment: ["https://fixture.local/sig.jpg"],
    status: "pending_review",
    dedupKey: "13900000001",
    mergedIntoMemberId: null,
    lastSyncedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as RecruitmentApplication;
}

function makeInviteCode(overrides: Partial<InviteCode> = {}): InviteCode {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    codeValue: `INV-TEST-${id.slice(0, 6)}`,
    codeType: "single_use",
    maxUses: 1,
    usedCount: 0,
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    createdByMemberId: randomUUID(),
    status: "active",
    revokedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as InviteCode;
}

function makeInviteCodeUsageRecord(
  overrides: Partial<InviteCodeUsageRecord> = {},
): InviteCodeUsageRecord {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    inviteCodeId: overrides.inviteCodeId ?? randomUUID(),
    usedByMemberId: overrides.usedByMemberId ?? randomUUID(),
    usedAt: overrides.usedAt ?? new Date(),
    createdAt: new Date(),
    ...overrides,
  } as InviteCodeUsageRecord;
}

describe("RecruitmentController (e2e-lite)", () => {
  let harness: TestHarness;

  beforeEach(async () => {
    harness = await buildTestHarness();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  // -------------------------------------------------------------------
  // [3.11-1] GET /recruitment/applications
  // -------------------------------------------------------------------
  describe("[3.11-1] GET /recruitment/applications", () => {
    it("DH+ 查询报名列表成功，展示飞书表单同步落库数据（含必填邮箱字段）", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      harness.db.recruitmentApplications.push(
        makeApplication({ name: "同步新生甲", email: "sync001@example.com" }),
      );
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .get("/recruitment/applications")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].email).toBe("sync001@example.com");
    });

    it("干事（非 DH+）查询报名列表 → 403", async () => {
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/recruitment/applications")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
    });

    it("同步延迟/失败场景：接口仍返回上次成功同步的数据+lastSyncedAt，不因此报错空白", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const staleSyncedAt = new Date("2026-01-01T00:00:00.000Z");
      harness.db.recruitmentApplications.push(
        makeApplication({ name: "陈旧同步数据", lastSyncedAt: staleSyncedAt }),
      );
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .get("/recruitment/applications")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.meta.lastSyncedAt).toBe(staleSyncedAt.toISOString());
    });
  });

  // -------------------------------------------------------------------
  // [3.11-2] POST /recruitment/applications/:id/review
  // -------------------------------------------------------------------
  describe("[3.11-2] POST /recruitment/applications/:id/review", () => {
    it("DH+ 审批通过后进入 approved，且写入 ApprovalRecord(subjectType='recruitment_onboarding')", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const application = makeApplication({ status: "pending_review" });
      harness.db.recruitmentApplications.push(application);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/recruitment/applications/${application.id}/review`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" });

      expect(res.status).toBe(201);
      expect(res.body.application.status).toBe("approved");

      const approval = harness.db.approvalRecords.find((r) => r.subjectId === application.id);
      expect(approval?.subjectType).toBe("recruitment_onboarding");
      expect(approval?.reviewRound).toBe("sole_by_department_head_or_instructor_chair");
      expect(approval?.decision).toBe("approved");
    });

    it("已是终态（onboarded）的报名再次 review → 409 状态非法迁移", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const application = makeApplication({ status: "onboarded" });
      harness.db.recruitmentApplications.push(application);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/recruitment/applications/${application.id}/review`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });
  });

  // -------------------------------------------------------------------
  // [3.11-3] POST /recruitment/applications/:id/merge
  // -------------------------------------------------------------------
  describe("[3.11-3] POST /recruitment/applications/:id/merge", () => {
    it("去重合并成功：mergedIntoMemberId 写入，status='onboarded'", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      const targetMember = makeMember();
      harness.db.members.push(dh, targetMember);
      const application = makeApplication({ status: "approved" });
      harness.db.recruitmentApplications.push(application);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/recruitment/applications/${application.id}/merge`)
        .set("Authorization", `Bearer ${token}`)
        .send({ targetMemberId: targetMember.id });

      expect(res.status).toBe(201);
      expect(res.body.application.status).toBe("onboarded");
      expect(res.body.application.mergedIntoMemberId).toBe(targetMember.id);
    });

    it("目标成员不存在 → 400 VALIDATION_FAILED", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const application = makeApplication({ status: "approved" });
      harness.db.recruitmentApplications.push(application);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/recruitment/applications/${application.id}/merge`)
        .set("Authorization", `Bearer ${token}`)
        .send({ targetMemberId: randomUUID() });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("已合并记录重复合并 → 409", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      const targetMember = makeMember();
      harness.db.members.push(dh, targetMember);
      const application = makeApplication({
        status: "onboarded",
        mergedIntoMemberId: targetMember.id,
      });
      harness.db.recruitmentApplications.push(application);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/recruitment/applications/${application.id}/merge`)
        .set("Authorization", `Bearer ${token}`)
        .send({ targetMemberId: targetMember.id });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("RESOURCE_CONFLICT");
    });
  });

  // -------------------------------------------------------------------
  // [3.11-4] POST /invite-codes
  // -------------------------------------------------------------------
  describe("[3.11-4] POST /invite-codes", () => {
    it("单次码生成成功，默认有效期取 .env INVITE_CODE_DEFAULT_EXPIRY_DAYS", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post("/invite-codes")
        .set("Authorization", `Bearer ${token}`)
        .send({ codeType: "single_use" });

      expect(res.status).toBe(201);
      expect(res.body.inviteCode.codeType).toBe("single_use");
      expect(res.body.inviteCode.maxUses).toBe(1);
      expect(res.body.inviteCode.status).toBe("active");
    });

    it("批量码生成成功，maxUses 按请求体生效", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post("/invite-codes")
        .set("Authorization", `Bearer ${token}`)
        .send({ codeType: "batch", maxUses: 20 });

      expect(res.status).toBe(201);
      expect(res.body.inviteCode.codeType).toBe("batch");
      expect(res.body.inviteCode.maxUses).toBe(20);
    });

    it("干事（非 DH+）生成邀请码 → 403", async () => {
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/invite-codes")
        .set("Authorization", `Bearer ${token}`)
        .send({ codeType: "single_use" });

      expect(res.status).toBe(403);
    });
  });

  // -------------------------------------------------------------------
  // [3.11-5] GET /invite-codes
  // -------------------------------------------------------------------
  describe("[3.11-5] GET /invite-codes", () => {
    it("DH+ 查询邀请码列表成功", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      harness.db.inviteCodes.push(makeInviteCode({ codeValue: "INV-LIST-TEST" }));
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .get("/invite-codes")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].codeValue).toBe("INV-LIST-TEST");
    });

    it("未带 token 查询邀请码列表 → 401", async () => {
      const res = await request(harness.app.getHttpServer()).get("/invite-codes");
      expect(res.status).toBe(401);
    });
  });

  // -------------------------------------------------------------------
  // [3.11-6] PATCH /invite-codes/:id/revoke
  // -------------------------------------------------------------------
  describe("[3.11-6] PATCH /invite-codes/:id/revoke", () => {
    it("作废后立即失效，即使未过期未用尽", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const inviteCode = makeInviteCode({ status: "active", usedCount: 0, maxUses: 10 });
      harness.db.inviteCodes.push(inviteCode);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .patch(`/invite-codes/${inviteCode.id}/revoke`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.inviteCode.status).toBe("revoked");
      expect(res.body.inviteCode.revokedAt).not.toBeNull();
    });

    it("已 exhausted 终态再作废 → 409 STATE_TRANSITION_ILLEGAL", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const inviteCode = makeInviteCode({ status: "exhausted", usedCount: 1, maxUses: 1 });
      harness.db.inviteCodes.push(inviteCode);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .patch(`/invite-codes/${inviteCode.id}/revoke`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });

    it("已 expired 终态（到期但字段仍 active 的派生态）再作废 → 409", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const inviteCode = makeInviteCode({
        status: "active",
        expiresAt: new Date("2020-01-01T00:00:00.000Z"),
      });
      harness.db.inviteCodes.push(inviteCode);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .patch(`/invite-codes/${inviteCode.id}/revoke`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });
  });

  // -------------------------------------------------------------------
  // [G42] GET /invite-codes/:id/usage-records（docs/23 §5 后端缺口）
  // -------------------------------------------------------------------
  describe("[G42] GET /invite-codes/:id/usage-records", () => {
    it("DH+ 查询邀请码使用记录成功，含消费者姓名与使用时间，按 usedAt 降序", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      const consumer1 = makeMember({ name: "新生甲" });
      const consumer2 = makeMember({ name: "新生乙" });
      harness.db.members.push(dh, consumer1, consumer2);
      const inviteCode = makeInviteCode({ codeType: "batch", maxUses: 10, usedCount: 2 });
      harness.db.inviteCodes.push(inviteCode);
      const earlier = new Date("2026-07-01T00:00:00.000Z");
      const later = new Date("2026-07-10T00:00:00.000Z");
      harness.db.inviteCodeUsageRecords.push(
        makeInviteCodeUsageRecord({
          inviteCodeId: inviteCode.id,
          usedByMemberId: consumer1.id,
          usedAt: earlier,
        }),
        makeInviteCodeUsageRecord({
          inviteCodeId: inviteCode.id,
          usedByMemberId: consumer2.id,
          usedAt: later,
        }),
      );
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .get(`/invite-codes/${inviteCode.id}/usage-records`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(2);
      // 降序：later（新生乙）排前面
      expect(res.body.data[0].usedByMemberId).toBe(consumer2.id);
      expect(res.body.data[0].usedByMemberName).toBe("新生乙");
      expect(res.body.data[0].usedAt).toBe(later.toISOString());
      expect(res.body.data[1].usedByMemberId).toBe(consumer1.id);
      expect(res.body.data[1].usedByMemberName).toBe("新生甲");
    });

    it("邀请码尚无使用记录 → 200 空数组（非错误）", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const inviteCode = makeInviteCode({ status: "active" });
      harness.db.inviteCodes.push(inviteCode);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .get(`/invite-codes/${inviteCode.id}/usage-records`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    });

    it("干事（非 DH+）查询使用记录 → 403", async () => {
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const inviteCode = makeInviteCode();
      harness.db.inviteCodes.push(inviteCode);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get(`/invite-codes/${inviteCode.id}/usage-records`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
    });

    it("邀请码不存在 → 404 NOT_FOUND", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .get(`/invite-codes/${randomUUID()}/usage-records`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    });

    it("非 UUID 的 :id → 400 VALIDATION_FAILED", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .get("/invite-codes/not-a-uuid/usage-records")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("未带 token 查询使用记录 → 401", async () => {
      const inviteCode = makeInviteCode();
      harness.db.inviteCodes.push(inviteCode);

      const res = await request(harness.app.getHttpServer()).get(
        `/invite-codes/${inviteCode.id}/usage-records`,
      );

      expect(res.status).toBe(401);
    });
  });

  // -------------------------------------------------------------------
  // [sync] syncFromFeishu()（飞书表单只读同步，非 REST 端点）
  // -------------------------------------------------------------------
  describe("[sync] syncFromFeishu()", () => {
    it("首次同步：fixture 记录 upsert 落库，落库即完成资料补全迁移至 pending_review", async () => {
      const result = await harness.recruitmentService.syncFromFeishu();

      expect(result.synced).toBe(2);
      expect(harness.db.recruitmentApplications).toHaveLength(2);
      for (const app of harness.db.recruitmentApplications) {
        expect(app.status).toBe("pending_review");
        expect(app.lastSyncedAt).not.toBeNull();
      }
    });

    it("红线：同步只回写表单原始字段，不触碰已审批记录的 status/mergedIntoMemberId", async () => {
      const targetMember = makeMember();
      harness.db.members.push(targetMember);
      const existing = makeApplication({
        feishuFormRecordId: "feishu-form-rec-fixture-0001",
        status: "onboarded",
        mergedIntoMemberId: targetMember.id,
        name: "旧名字待更新",
      });
      harness.db.recruitmentApplications.push(existing);

      await harness.recruitmentService.syncFromFeishu();

      const reloaded = harness.db.recruitmentApplications.find((a) => a.id === existing.id);
      expect(reloaded?.status).toBe("onboarded");
      expect(reloaded?.mergedIntoMemberId).toBe(targetMember.id);
      // 原始字段（name）应已被同步覆盖为 fixture 最新值，证明"只读同步落库"确实执行。
      expect(reloaded?.name).not.toBe("旧名字待更新");
    });
  });

  // -------------------------------------------------------------------
  // C-INPUT（docs/17 波C 表格）：另外 3 处 `:id` 路径参数此前零校验，非 UUID
  // 字符串会被 `recruitment.service.ts` 内部查询原样拼进 SQL 触发 Postgres
  // 22P02 500（`invite-codes/:id/usage-records` 已在 G42 修好，见
  // `recruitment.service.ts:354`，本卡未触碰，故不在此重复测试）。
  // -------------------------------------------------------------------
  describe("C-INPUT：非 UUID 路径参数 → 400", () => {
    it("[POST /recruitment/applications/:id/review] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post("/recruitment/applications/not-a-uuid/review")
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /recruitment/applications/:id/merge] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post("/recruitment/applications/not-a-uuid/merge")
        .set("Authorization", `Bearer ${token}`)
        .send({ targetMemberId: randomUUID() });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[PATCH /invite-codes/:id/revoke] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/invite-codes/not-a-uuid/revoke")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });
});
