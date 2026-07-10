import "reflect-metadata";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";
import * as bcrypt from "bcryptjs";

import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { JwtStrategy } from "./strategies/jwt.strategy";
import { FeishuOAuthStrategy } from "./strategies/feishu-oauth.strategy";
import { TokenBlacklistService } from "./token-blacklist.service";
import { LoginRateLimiterService } from "./login-rate-limiter.service";
import { OAuthStateStore } from "./oauth-state-store.service";
import { FEISHU_HTTP_CLIENT, JWT_SECRET_TOKEN } from "./auth.constants";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { InviteCode } from "./entities/invite-code.entity";
import {
  FakeDb,
  FakeImAccountBindingRepo,
  FakeInviteCodeRepo,
  FakeMemberRepo,
  FakeRoleAssignmentRepo,
} from "./test-support/fake-db";
import { FakeFeishuHttpClient } from "./test-support/fake-feishu-client";

const TEST_JWT_SECRET = "auth-spec-test-secret-not-for-production-use-32c";

// 与《接口》§2.1 表格逐条对应关系见文末汇总注释；本文件内每个 `it()`
// 标题前缀标注对应端点行，方便核对。

process.env.ADMIN_CONSOLE_DOMAIN = "console.example.com";
process.env.MOBILE_PORTAL_DOMAIN = "m.example.com";
process.env.LANDING_DOMAIN = "example.com";
process.env.FEISHU_APP_ID = "cli_test_app_id";

interface TestHarness {
  app: INestApplication;
  db: FakeDb;
  feishuClient: FakeFeishuHttpClient;
  jwtService: JwtService;
  redis: RedisMock;
}

async function buildTestHarness(
  userInfoByCode: Record<string, { feishuUserId: string; name?: string }> = {},
): Promise<TestHarness> {
  const db = new FakeDb();
  const redis = new RedisMock();
  const feishuClient = new FakeFeishuHttpClient(userInfoByCode);

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({
        secret: TEST_JWT_SECRET,
        signOptions: { expiresIn: "1h" },
      }),
    ],
    controllers: [AuthController],
    providers: [
      AuthService,
      JwtStrategy,
      FeishuOAuthStrategy,
      TokenBlacklistService,
      LoginRateLimiterService,
      OAuthStateStore,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: "AUTH_REDIS_CLIENT", useValue: redis },
      { provide: FEISHU_HTTP_CLIENT, useValue: feishuClient },
      { provide: getRepositoryToken(Member), useValue: new FakeMemberRepo(db) },
      {
        provide: getRepositoryToken(RoleAssignment),
        useValue: new FakeRoleAssignmentRepo(db),
      },
      {
        provide: getRepositoryToken(ImAccountBinding),
        useValue: new FakeImAccountBindingRepo(db),
      },
      {
        provide: getRepositoryToken(InviteCode),
        useValue: new FakeInviteCodeRepo(db),
      },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  return { app, db, feishuClient, jwtService, redis };
}

function futureDate(hours: number): Date {
  return new Date(Date.now() + hours * 60 * 60 * 1000);
}

function seedInviteCode(
  db: FakeDb,
  overrides: Partial<InviteCode> = {},
): InviteCode {
  const code: InviteCode = {
    id: `code-${db.inviteCodes.length + 1}-${Math.random().toString(36).slice(2)}`,
    codeValue: "INVITE-DEFAULT",
    codeType: "single_use",
    maxUses: 1,
    usedCount: 0,
    expiresAt: futureDate(24),
    createdByMemberId: "creator-member-id",
    createdByMember: undefined as unknown as Member,
    status: "active",
    revokedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
  db.inviteCodes.push(code);
  return code;
}

function seedMember(db: FakeDb, overrides: Partial<Member> = {}): Member {
  const member: Member = {
    id: `member-${db.members.length + 1}-${Math.random().toString(36).slice(2)}`,
    name: "测试成员",
    studentId: `S${db.members.length + 1000}`,
    grade: "2023",
    major: null,
    phone: `1380000${String(db.members.length).padStart(4, "0")}`,
    email: null,
    department: "photo",
    baseRole: "staff",
    status: "active",
    authProvider: "invite_code",
    passwordHash: null,
    departedAt: null,
    retentionArchivedAt: null,
    skills: [],
    roleAssignments: [],
    imAccountBindings: [],
    timetableSlots: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
  db.members.push(member);
  return member;
}

describe("auth 模块（《接口》§2.1 全部 7 端点）", () => {
  let harness: TestHarness;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
      harness.redis.disconnect();
    }
  });

  // =====================================================================
  // GET /auth/feishu/authorize-url — 表格行1
  // =====================================================================
  describe("GET /auth/feishu/authorize-url", () => {
    it("[正常] 返回的 url 含正确 app_id/redirect_uri/state 参数", async () => {
      harness = await buildTestHarness();
      const res = await request(harness.app.getHttpServer())
        .get("/auth/feishu/authorize-url")
        .query({ redirect: "https://console.example.com/dashboard" });

      expect(res.status).toBe(200);
      const url = new URL(res.body.url);
      expect(url.searchParams.get("app_id")).toBe("cli_test_app_id");
      expect(url.searchParams.get("redirect_uri")).toBe(
        "https://console.example.com/api/v1/auth/feishu/callback",
      );
      expect(url.searchParams.get("state")).toBeTruthy();
    });

    it("[异常] redirect 传入非本站域名时拒绝并返回 VALIDATION_FAILED（防开放重定向）", async () => {
      harness = await buildTestHarness();
      const res = await request(harness.app.getHttpServer())
        .get("/auth/feishu/authorize-url")
        .query({ redirect: "https://evil-phishing-site.example" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
      expect(typeof res.body.error.message).toBe("string");
      expect(res.body.error.message).not.toMatch(/error|exception|null|undefined/i);
    });
  });

  // =====================================================================
  // GET /auth/feishu/callback — 表格行2
  // =====================================================================
  describe("GET /auth/feishu/callback", () => {
    it("[正常] 已绑定成员正常换 token 登录成功；state 防CSRF校验通过", async () => {
      harness = await buildTestHarness({
        "valid-code-1": { feishuUserId: "ou_bound_user", name: "小明" },
      });
      const member = seedMember(harness.db, { name: "小明" });
      harness.db.imBindings.push({
        id: "binding-1",
        memberId: member.id,
        member,
        imChannel: "feishu",
        imUserId: "ou_bound_user",
        isPrimary: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const authorizeRes = await request(harness.app.getHttpServer()).get(
        "/auth/feishu/authorize-url",
      );
      const state = new URL(authorizeRes.body.url).searchParams.get("state");

      const res = await request(harness.app.getHttpServer())
        .get("/auth/feishu/callback")
        .query({ code: "valid-code-1", state });

      expect(res.status).toBe(200);
      expect(res.body.token).toEqual(expect.any(String));
      expect(res.body.member.id).toBe(member.id);
      expect(res.body.member.passwordHash).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toContain("passwordHash");
    });

    it("[红线] 查无对应成员时返回 needsRegistration:true，且不得自动创建 Member", async () => {
      harness = await buildTestHarness({
        "unbound-code": { feishuUserId: "ou_unknown_user" },
      });
      const beforeCount = harness.db.members.length;

      const authorizeRes = await request(harness.app.getHttpServer()).get(
        "/auth/feishu/authorize-url",
      );
      const state = new URL(authorizeRes.body.url).searchParams.get("state");

      const res = await request(harness.app.getHttpServer())
        .get("/auth/feishu/callback")
        .query({ code: "unbound-code", state });

      expect(res.status).toBe(200);
      expect(res.body.needsRegistration).toBe(true);
      expect(res.body.feishuUserId).toBe("ou_unknown_user");
      expect(harness.db.members.length).toBe(beforeCount); // 红线：未自动建档
    });

    it("[异常] 伪造/未知 state 拒绝；code 重复使用第二次拒绝", async () => {
      harness = await buildTestHarness({
        "code-a": { feishuUserId: "ou_a" },
      });

      // 场景1：伪造 state（从未由 authorize-url 签发过）
      const forgedRes = await request(harness.app.getHttpServer())
        .get("/auth/feishu/callback")
        .query({ code: "code-a", state: "forged-state-never-issued" });
      expect(forgedRes.status).toBe(400);
      expect(forgedRes.body.error.code).toBe("VALIDATION_FAILED");

      // 场景2：code 重复使用——第一次用合法 state 成功换取，第二次换一个
      // 新签发的合法 state 但复用同一个 code，必须失败（code 本身一次性）
      const state1Res = await request(harness.app.getHttpServer()).get(
        "/auth/feishu/authorize-url",
      );
      const state1 = new URL(state1Res.body.url).searchParams.get("state");
      const firstUse = await request(harness.app.getHttpServer())
        .get("/auth/feishu/callback")
        .query({ code: "code-a", state: state1 });
      expect(firstUse.status).toBe(200);
      expect(firstUse.body.needsRegistration).toBe(true); // ou_a 未绑定，但换码本身应成功

      const state2Res = await request(harness.app.getHttpServer()).get(
        "/auth/feishu/authorize-url",
      );
      const state2 = new URL(state2Res.body.url).searchParams.get("state");
      const secondUse = await request(harness.app.getHttpServer())
        .get("/auth/feishu/callback")
        .query({ code: "code-a", state: state2 });
      expect(secondUse.status).toBe(400);
      expect(secondUse.body.error.code).toBe("VALIDATION_FAILED");
    });
  });

  // =====================================================================
  // POST /auth/invite-code/validate — 表格行3
  // =====================================================================
  describe("POST /auth/invite-code/validate", () => {
    it("[正常] 有效码返回 valid:true 及剩余次数", async () => {
      harness = await buildTestHarness();
      seedInviteCode(harness.db, {
        codeValue: "ACTIVE-CODE",
        maxUses: 5,
        usedCount: 2,
      });

      const res = await request(harness.app.getHttpServer())
        .post("/auth/invite-code/validate")
        .send({ codeValue: "ACTIVE-CODE" });

      expect(res.status).toBe(200);
      expect(res.body).toEqual(
        expect.objectContaining({ valid: true, codeType: "single_use", remainingUses: 3 }),
      );
    });

    it.each([
      ["已用尽", { usedCount: 1, maxUses: 1, expiresAt: futureDate(24) }, "用完了"],
      ["已过期", { usedCount: 0, maxUses: 1, expiresAt: futureDate(-1) }, "过期了"],
      ["已作废", { usedCount: 0, maxUses: 1, status: "revoked" as const }, "撤销了"],
    ])(
      "[异常] %s 的邀请码返回 valid:false 且文案与其他状态不同",
      async (_label, overrides, expectedFragment) => {
        harness = await buildTestHarness();
        seedInviteCode(harness.db, { codeValue: "BAD-CODE", ...overrides });

        const res = await request(harness.app.getHttpServer())
          .post("/auth/invite-code/validate")
          .send({ codeValue: "BAD-CODE" });

        expect(res.status).toBe(200);
        expect(res.body.valid).toBe(false);
        expect(res.body.message).toContain(expectedFragment);
      },
    );

    it("[补充] 邀请码不存在时返回 valid:false（非 HTTP 错误）", async () => {
      harness = await buildTestHarness();
      const res = await request(harness.app.getHttpServer())
        .post("/auth/invite-code/validate")
        .send({ codeValue: "NEVER-EXISTED" });

      expect(res.status).toBe(200);
      expect(res.body.valid).toBe(false);
    });
  });

  // =====================================================================
  // POST /auth/invite-code/register — 表格行4
  // =====================================================================
  describe("POST /auth/invite-code/register", () => {
    it("[正常] 全字段合法时创建 Member(authProvider='invite_code')，写入使用记录，usedCount 原子自增", async () => {
      harness = await buildTestHarness();
      const code = seedInviteCode(harness.db, { codeValue: "REG-OK" });

      const res = await request(harness.app.getHttpServer())
        .post("/auth/invite-code/register")
        .send({
          codeValue: "REG-OK",
          name: "新干事",
          studentId: "S20230001",
          phone: "13800001111",
          email: "new@example.com",
          password: "SuperSecret123",
          department: "video",
        });

      expect(res.status).toBe(201);
      expect(res.body.token).toEqual(expect.any(String));
      expect(res.body.member.authProvider).toBe("invite_code");
      expect(res.body.member.passwordHash).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toContain("passwordHash");

      const updatedCode = harness.db.inviteCodes.find((c) => c.id === code.id);
      expect(updatedCode?.usedCount).toBe(1);
      expect(harness.db.usageRecords).toHaveLength(1);
      expect(harness.db.usageRecords[0]?.usedByMemberId).toBe(res.body.member.id);
    });

    it("[异常] 邀请码无效/已耗尽时返回 RESOURCE_CONFLICT", async () => {
      harness = await buildTestHarness();
      seedInviteCode(harness.db, {
        codeValue: "REG-EXHAUSTED",
        usedCount: 1,
        maxUses: 1,
      });

      const res = await request(harness.app.getHttpServer())
        .post("/auth/invite-code/register")
        .send({
          codeValue: "REG-EXHAUSTED",
          name: "小李",
          studentId: "S20230002",
          phone: "13800002222",
          password: "SuperSecret123",
          department: "photo",
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("RESOURCE_CONFLICT");
    });

    it("[异常] 手机号/学号已存在时返回 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      seedInviteCode(harness.db, { codeValue: "REG-DUP", maxUses: 5 });
      seedMember(harness.db, { phone: "13800003333" });

      const res = await request(harness.app.getHttpServer())
        .post("/auth/invite-code/register")
        .send({
          codeValue: "REG-DUP",
          name: "重复手机号",
          studentId: "S20230003",
          phone: "13800003333",
          password: "SuperSecret123",
          department: "photo",
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
      expect(res.body.error.message).toContain("已经注册过了");
    });

    it("[STOP判据] 并发用同一个 single_use 邀请码注册两次，仅一个成功，另一个 RESOURCE_CONFLICT", async () => {
      harness = await buildTestHarness();
      seedInviteCode(harness.db, { codeValue: "REG-RACE", maxUses: 1 });

      const makeRequest = (studentId: string, phone: string) =>
        request(harness.app.getHttpServer())
          .post("/auth/invite-code/register")
          .send({
            codeValue: "REG-RACE",
            name: "并发用户",
            studentId,
            phone,
            password: "SuperSecret123",
            department: "photo",
          });

      const [resA, resB] = await Promise.all([
        makeRequest("S-RACE-A", "13900000001"),
        makeRequest("S-RACE-B", "13900000002"),
      ]);

      const statuses = [resA.status, resB.status].sort();
      expect(statuses).toEqual([201, 409]);

      const successCount = [resA, resB].filter((r) => r.status === 201).length;
      expect(successCount).toBe(1); // 判据：不得两次都成功

      const membersCreated = harness.db.members.filter((m) =>
        ["S-RACE-A", "S-RACE-B"].includes(m.studentId),
      );
      expect(membersCreated).toHaveLength(1);
    });
  });

  // =====================================================================
  // POST /auth/login — 表格行5
  // =====================================================================
  describe("POST /auth/login", () => {
    it("[正常] 正确账密登录成功签发 JWT，响应体不含 passwordHash", async () => {
      harness = await buildTestHarness();
      seedMember(harness.db, {
        phone: "13811112222",
        passwordHash: await hashPassword("CorrectPass123"),
      });

      const res = await request(harness.app.getHttpServer())
        .post("/auth/login")
        .send({ identifier: "13811112222", password: "CorrectPass123" });

      expect(res.status).toBe(200);
      expect(res.body.token).toEqual(expect.any(String));
      expect(JSON.stringify(res.body)).not.toContain("passwordHash");
    });

    it("[红线] 密码错误与账号不存在返回完全相同的文案（防账号枚举）", async () => {
      harness = await buildTestHarness();
      seedMember(harness.db, {
        phone: "13822223333",
        passwordHash: await hashPassword("RealPassword"),
      });

      const wrongPasswordRes = await request(harness.app.getHttpServer())
        .post("/auth/login")
        .send({ identifier: "13822223333", password: "WrongPassword" });

      const noAccountRes = await request(harness.app.getHttpServer())
        .post("/auth/login")
        .send({ identifier: "no-such-account@example.com", password: "Anything123" });

      expect(wrongPasswordRes.status).toBe(400);
      expect(noAccountRes.status).toBe(400);
      expect(wrongPasswordRes.body).toEqual(noAccountRes.body); // 字节级一致
      expect(wrongPasswordRes.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[异常] 连续5次错误密码后触发临时限流 RATE_LIMITED", async () => {
      harness = await buildTestHarness();
      seedMember(harness.db, {
        phone: "13833334444",
        passwordHash: await hashPassword("RealPassword"),
      });

      for (let i = 0; i < 5; i += 1) {
        const res = await request(harness.app.getHttpServer())
          .post("/auth/login")
          .send({ identifier: "13833334444", password: "WrongPassword" });
        expect(res.status).toBe(400);
      }

      const sixthRes = await request(harness.app.getHttpServer())
        .post("/auth/login")
        .send({ identifier: "13833334444", password: "RealPassword" }); // 即便这次密码正确也应被限流拦下

      expect(sixthRes.status).toBe(429);
      expect(sixthRes.body.error.code).toBe("RATE_LIMITED");
    });
  });

  // =====================================================================
  // POST /auth/dev-login — docs/11 §4.3 三态开关新增端点（非《接口》§2.1
  // 原表 7 端点之一）。仅 AUTH_MODE=jwt-passthrough 模式响应，其余模式
  // 404。每条用例显式设置/复原 process.env.AUTH_MODE，避免跨用例污染。
  // =====================================================================
  describe("POST /auth/dev-login（仅 AUTH_MODE=jwt-passthrough 可用）", () => {
    const originalAuthMode = process.env.AUTH_MODE;
    const originalNodeEnv = process.env.NODE_ENV;

    afterEach(() => {
      if (originalAuthMode === undefined) {
        delete process.env.AUTH_MODE;
      } else {
        process.env.AUTH_MODE = originalAuthMode;
      }
      if (originalNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = originalNodeEnv;
      }
    });

    it("[正常] jwt-passthrough 模式下未知学号自动确保 seed 成员并签发真 JWT", async () => {
      process.env.AUTH_MODE = "jwt-passthrough";
      harness = await buildTestHarness();

      const res = await request(harness.app.getHttpServer())
        .post("/auth/dev-login")
        .send({ identifier: "S9001" });

      expect(res.status).toBe(200);
      expect(res.body.token).toEqual(expect.any(String));
      expect(res.body.member.studentId).toBe("S9001");
      expect(JSON.stringify(res.body)).not.toContain("passwordHash");

      // 签发的 token 是真 JWT，能过真实 JwtAuthGuard 链路（/auth/me 可用）
      const meRes = await request(harness.app.getHttpServer())
        .get("/auth/me")
        .set("Authorization", `Bearer ${res.body.token}`);
      expect(meRes.status).toBe(200);
      expect(meRes.body.member.studentId).toBe("S9001");
    });

    it("[正常] 已存在学号且角色匹配时复用既有成员并签发 JWT（不重复建档）", async () => {
      process.env.AUTH_MODE = "jwt-passthrough";
      harness = await buildTestHarness();
      const existing = seedMember(harness.db, {
        studentId: "S9002",
        baseRole: "staff",
      });

      const res = await request(harness.app.getHttpServer())
        .post("/auth/dev-login")
        .send({ identifier: "S9002", role: "staff" });

      expect(res.status).toBe(200);
      expect(res.body.member.id).toBe(existing.id);
      expect(harness.db.members.filter((m) => m.studentId === "S9002")).toHaveLength(1);
    });

    it("[异常] 已存在学号但请求角色不符时返回 RESOURCE_CONFLICT（不静默改写既有角色）", async () => {
      process.env.AUTH_MODE = "jwt-passthrough";
      harness = await buildTestHarness();
      seedMember(harness.db, { studentId: "S9003", baseRole: "staff" });

      const res = await request(harness.app.getHttpServer())
        .post("/auth/dev-login")
        .send({ identifier: "S9003", role: "chair" });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("RESOURCE_CONFLICT");
    });

    it("[红线] AUTH_MODE=mock 时返回 404（dev-login 在 mock 模式不可用）", async () => {
      process.env.AUTH_MODE = "mock";
      harness = await buildTestHarness();

      const res = await request(harness.app.getHttpServer())
        .post("/auth/dev-login")
        .send({ identifier: "S9004" });

      expect(res.status).toBe(404);
    });

    it("[红线] AUTH_MODE=feishu-oauth（生产终态）时返回 404（dev-login 绝不进生产）", async () => {
      process.env.AUTH_MODE = "feishu-oauth";
      harness = await buildTestHarness();

      const res = await request(harness.app.getHttpServer())
        .post("/auth/dev-login")
        .send({ identifier: "S9005" });

      expect(res.status).toBe(404);
    });

    // AUDIT-WIRE-A.md §2.4 R4 核心返修：此前测试集完全没有一条真正同时设置
    // NODE_ENV=production 与 AUTH_MODE=jwt-passthrough 的用例——上面那条标题
    // 写着"绝不进生产"的用例实际只验证了 feishu-oauth 模式下 404，与"生产环境
    // 下 dev-login 不可达"不是一回事。真实起 api 复现过：该组合此前会 200
    // 签发任意学号的真实 JWT。本条用例才是名副其实覆盖"生产环境"这个判据。
    it("[红线] NODE_ENV=production 且 AUTH_MODE=jwt-passthrough 时返回 404（真正意义上的\"dev-login 绝不进生产\"，非 feishu-oauth 模式判据）", async () => {
      process.env.AUTH_MODE = "jwt-passthrough";
      process.env.NODE_ENV = "production";
      harness = await buildTestHarness();

      const res = await request(harness.app.getHttpServer())
        .post("/auth/dev-login")
        .send({ identifier: "prodleaktest01" });

      expect(res.status).toBe(404);
    });

    it("[异常] identifier 缺失时返回校验错误（非 500）", async () => {
      process.env.AUTH_MODE = "jwt-passthrough";
      harness = await buildTestHarness();

      const res = await request(harness.app.getHttpServer())
        .post("/auth/dev-login")
        .send({});

      expect(res.status).toBe(400);
    });
  });

  // =====================================================================
  // POST /auth/logout — 表格行6
  // =====================================================================
  describe("POST /auth/logout", () => {
    it("[正常] token 加入服务端黑名单（Redis）", async () => {
      harness = await buildTestHarness();
      const member = seedMember(harness.db, {
        phone: "13844445555",
        passwordHash: await hashPassword("Pass12345678"),
      });
      const loginRes = await request(harness.app.getHttpServer())
        .post("/auth/login")
        .send({ identifier: member.phone, password: "Pass12345678" });
      const token = loginRes.body.token as string;

      const res = await request(harness.app.getHttpServer())
        .post("/auth/logout")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true });
    });

    it("[异常] 已登出 token 再次调用任意接口返回 UNAUTHENTICATED", async () => {
      harness = await buildTestHarness();
      const member = seedMember(harness.db, {
        phone: "13855556666",
        passwordHash: await hashPassword("Pass12345678"),
      });
      const loginRes = await request(harness.app.getHttpServer())
        .post("/auth/login")
        .send({ identifier: member.phone, password: "Pass12345678" });
      const token = loginRes.body.token as string;

      await request(harness.app.getHttpServer())
        .post("/auth/logout")
        .set("Authorization", `Bearer ${token}`);

      const reuseRes = await request(harness.app.getHttpServer())
        .get("/auth/me")
        .set("Authorization", `Bearer ${token}`);

      expect(reuseRes.status).toBe(401);
      expect(reuseRes.body.error.code).toBe("UNAUTHENTICATED");
    });
  });

  // =====================================================================
  // GET /auth/me — 表格行7
  // =====================================================================
  describe("GET /auth/me", () => {
    it("[正常] 返回当前登录成员完整信息 + 当前生效叠加角色列表", async () => {
      harness = await buildTestHarness();
      const member = seedMember(harness.db, {
        phone: "13866667777",
        passwordHash: await hashPassword("Pass12345678"),
        baseRole: "department_head",
      });
      harness.db.roleAssignments.push({
        id: "ra-1",
        memberId: member.id,
        member,
        roleType: "project_leader",
        scopeProjectId: null,
        assignedByMemberId: "someone",
        assignedByMember: null,
        startedAt: new Date(),
        endedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      // 已结束的角色任命不应计入
      harness.db.roleAssignments.push({
        id: "ra-2",
        memberId: member.id,
        member,
        roleType: "equipment_manager",
        scopeProjectId: null,
        assignedByMemberId: "someone",
        assignedByMember: null,
        startedAt: new Date(),
        endedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const loginRes = await request(harness.app.getHttpServer())
        .post("/auth/login")
        .send({ identifier: member.phone, password: "Pass12345678" });
      const token = loginRes.body.token as string;

      const res = await request(harness.app.getHttpServer())
        .get("/auth/me")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.member.id).toBe(member.id);
      expect(res.body.roles).toEqual(["DH", "+PL"]);
      expect(JSON.stringify(res.body)).not.toContain("passwordHash");
    });

    it("[异常] token 过期返回 UNAUTHENTICATED", async () => {
      harness = await buildTestHarness();
      const member = seedMember(harness.db, { phone: "13877778888" });
      const expiredToken = await harness.jwtService.signAsync(
        { sub: member.id },
        { jwtid: "expired-jti", expiresIn: -10 },
      );

      const res = await request(harness.app.getHttpServer())
        .get("/auth/me")
        .set("Authorization", `Bearer ${expiredToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("UNAUTHENTICATED");
    });
  });
});

async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 4); // 测试用低 cost，加速用例执行
}
