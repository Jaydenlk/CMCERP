// `recruitment-batch-token.controller.spec.ts` — G52（docs/25 §「G52 —
// recruitment 域 batch-token/batch-review 后端设施完全不存在」）HTTP 契约层
// 锚定测试。结构与 `../task/task-batch-token.controller.spec.ts`（G48）
// 完全对称：
//   [1] GET /recruitment/applications/batch-token：未认证 401；权限不足
//       403；token 不存在 → valid:false；token 存在 → valid:true + 完整
//       payload 回显（peek 不消费）。
//   [2] POST /recruitment/applications/batch-review：消费 token 后逐条真调
//       `RecruitmentService.reviewApplication()`，`RecruitmentApplication.status`
//       真实迁移；token 已消费/伪造 → 409 STATE_TRANSITION_ILLEGAL；显式
//       applicationIds 越出 token 绑定集合 → 400 VALIDATION_FAILED；重放
//       同一 token 第二次提交 → 409（一次性语义端到端验证）。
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

import { RecruitmentBatchTokenController } from "./recruitment-batch-token.controller";
import { RecruitmentBatchTokenStore } from "./recruitment-batch-token.store";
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

const TEST_JWT_SECRET = "recruitment-batch-token-spec-test-secret-32chars";

interface TestHarness {
  app: INestApplication;
  db: FakeRecruitmentDb;
  jwtService: JwtService;
  tokenStore: RecruitmentBatchTokenStore;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeRecruitmentDb();
  const authRedis = new RedisMock();
  const batchTokenRedis = new RedisMock() as unknown as Redis;
  const tokenStore = new RecruitmentBatchTokenStore(batchTokenRedis);

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [RecruitmentBatchTokenController],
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
      { provide: REDIS_CLIENT, useValue: authRedis },
      { provide: IM_CHANNEL_REGISTRY, useValue: { feishu: undefined } },
      { provide: RecruitmentBatchTokenStore, useValue: tokenStore },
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

describe("RecruitmentBatchTokenController（G52 batch-token/batch-review HTTP 端点）", () => {
  let harness: TestHarness;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  describe("GET /recruitment/applications/batch-token", () => {
    it("[异常] 未认证 → 401", async () => {
      harness = await buildTestHarness();
      const res = await request(harness.app.getHttpServer())
        .get("/recruitment/applications/batch-token")
        .query({ token: "whatever" });
      expect(res.status).toBe(401);
    });

    it("[异常] 干事（非 DH+）→ 403 FORBIDDEN_ROLE（权限对齐既有 recruitment 端点 DH+）", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      const jwt = await issueJwt(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/recruitment/applications/batch-token")
        .set("Authorization", `Bearer ${jwt}`)
        .query({ token: "whatever" });

      expect(res.status).toBe(403);
    });

    it("[正常] 部长：token 不存在 → valid:false, applicationIds:[]", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const jwt = await issueJwt(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .get("/recruitment/applications/batch-token")
        .set("Authorization", `Bearer ${jwt}`)
        .query({ token: "forged-token" })
        .expect(200);

      expect(res.body).toEqual({ valid: false, applicationIds: [] });
    });

    it("[正常] 部长：真实 token → valid:true + payload 回显，peek 不消费（可重复读）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const jwt = await issueJwt(harness.jwtService, deptHead.id);

      const appA = randomUUID();
      const appB = randomUUID();
      const token = await harness.tokenStore.issueToken({
        action: "batch_review",
        applicationIds: [appA, appB],
      });

      const res1 = await request(harness.app.getHttpServer())
        .get("/recruitment/applications/batch-token")
        .set("Authorization", `Bearer ${jwt}`)
        .query({ token })
        .expect(200);
      expect(res1.body).toEqual({ valid: true, applicationIds: [appA, appB] });

      const res2 = await request(harness.app.getHttpServer())
        .get("/recruitment/applications/batch-token")
        .set("Authorization", `Bearer ${jwt}`)
        .query({ token })
        .expect(200);
      expect(res2.body.valid).toBe(true);
    });
  });

  describe("POST /recruitment/applications/batch-review", () => {
    it("[正常] 消费 token 后逐条真调 reviewApplication()，RecruitmentApplication.status 真实迁移", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const appA = makeApplication({ status: "pending_review" });
      const appB = makeApplication({ status: "pending_review" });
      harness.db.recruitmentApplications.push(appA, appB);

      const jwt = await issueJwt(harness.jwtService, deptHead.id);
      const token = await harness.tokenStore.issueToken({
        action: "batch_review",
        applicationIds: [appA.id, appB.id],
      });

      const res = await request(harness.app.getHttpServer())
        .post("/recruitment/applications/batch-review")
        .set("Authorization", `Bearer ${jwt}`)
        .send({ token, decision: "approved" })
        .expect(201);

      expect(res.body.approved.sort()).toEqual([appA.id, appB.id].sort());
      expect(res.body.failed).toEqual([]);

      const persistedA = harness.db.recruitmentApplications.find((a) => a.id === appA.id);
      const persistedB = harness.db.recruitmentApplications.find((a) => a.id === appB.id);
      expect(persistedA?.status).toBe("approved");
      expect(persistedB?.status).toBe("approved");
    });

    it("[核心] 一次性消费：同一 token 提交两次，第二次 409 STATE_TRANSITION_ILLEGAL（重放拒）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const app = makeApplication({ status: "pending_review" });
      harness.db.recruitmentApplications.push(app);

      const jwt = await issueJwt(harness.jwtService, deptHead.id);
      const token = await harness.tokenStore.issueToken({
        action: "batch_review",
        applicationIds: [app.id],
      });

      await request(harness.app.getHttpServer())
        .post("/recruitment/applications/batch-review")
        .set("Authorization", `Bearer ${jwt}`)
        .send({ token, decision: "approved" })
        .expect(201);

      const replay = await request(harness.app.getHttpServer())
        .post("/recruitment/applications/batch-review")
        .set("Authorization", `Bearer ${jwt}`)
        .send({ token, decision: "approved" });

      expect(replay.status).toBe(409);
      expect(replay.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });

    it("[异常] 伪造 token → 409 STATE_TRANSITION_ILLEGAL", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const jwt = await issueJwt(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/recruitment/applications/batch-review")
        .set("Authorization", `Bearer ${jwt}`)
        .send({ token: "forged-token", decision: "approved" });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("STATE_TRANSITION_ILLEGAL");
    });

    it("[异常] 显式 applicationIds 越出 token 绑定集合 → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const boundApp = makeApplication({ status: "pending_review" });
      const outsideApp = makeApplication({ status: "pending_review" });
      harness.db.recruitmentApplications.push(boundApp, outsideApp);

      const jwt = await issueJwt(harness.jwtService, deptHead.id);
      const token = await harness.tokenStore.issueToken({
        action: "batch_review",
        applicationIds: [boundApp.id],
      });

      const res = await request(harness.app.getHttpServer())
        .post("/recruitment/applications/batch-review")
        .set("Authorization", `Bearer ${jwt}`)
        .send({ token, applicationIds: [outsideApp.id], decision: "approved" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[异常] 未认证 → 401", async () => {
      harness = await buildTestHarness();
      const res = await request(harness.app.getHttpServer())
        .post("/recruitment/applications/batch-review")
        .send({ token: "whatever", decision: "approved" });
      expect(res.status).toBe(401);
    });
  });
});
