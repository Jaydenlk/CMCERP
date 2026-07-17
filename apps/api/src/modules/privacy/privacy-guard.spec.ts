// `privacy-guard.spec.ts` — 《架构》§5 危险区表 `privacy/` 行验证命令：
// `pnpm --filter api test privacy-guard` 全绿 + 以"干事"角色跑一遍全 API
// 端点确认无法看到他人数据。
//
// 覆盖范围：
//   A. `VisibilityScopeScannerService`（启动期扫描器）
//   B. `VisibilityGuard`（请求期角色范围校验）
//   C. `AuditInterceptor`（越权访问必须同请求写审计，否则拒绝返回数据）
//   D. 危险区判据本体：以"干事"（ST）角色 mock token 跑一遍当前已存在的
//      全部 API 端点（T04 落地时点：auth/ 7 个 + privacy/ 4 个，共 11 个），
//      确认无法看到他人数据（《数据模型》§16 判据、《架构》§5 表）。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import {
  Controller,
  Get,
  INestApplication,
  Req,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { DiscoveryModule, MetadataScanner, Reflector } from "@nestjs/core";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { VisibilityScope } from "./decorators/visibility-scope.decorator";
import { VisibilityGuard } from "./guards/visibility.guard";
import { AuditInterceptor } from "./interceptors/audit.interceptor";
import {
  MissingVisibilityScopeError,
  VisibilityScopeScannerService,
} from "./visibility-scope.scanner";
import { PrivacyController } from "./privacy.controller";
import { PrivacyService } from "./privacy.service";
import { AuditLog } from "./entities/audit-log.entity";
import { DataRetentionConfig } from "./entities/data-retention-config.entity";
import {
  FakeAuditLogRepo,
  FakeDataRetentionConfigRepo,
  FakeMemberRepo as FakePrivacyMemberRepo,
  FakePrivacyDb,
  FakeRoleAssignmentRepo as FakePrivacyRoleAssignmentRepo,
} from "./test-support/fake-privacy-db";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { InviteCode } from "../auth/entities/invite-code.entity";
import { AuthController } from "../auth/auth.controller";
import { AuthService } from "../auth/auth.service";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { FeishuOAuthStrategy } from "../auth/strategies/feishu-oauth.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { LoginRateLimiterService } from "../auth/login-rate-limiter.service";
import { OAuthStateStore } from "../auth/oauth-state-store.service";
import { FEISHU_HTTP_CLIENT, JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";
import {
  FakeDb,
  FakeImAccountBindingRepo,
  FakeInviteCodeRepo,
  FakeMemberRepo,
  FakeRoleAssignmentRepo,
} from "../auth/test-support/fake-db";
import { FakeFeishuHttpClient } from "../auth/test-support/fake-feishu-client";

const TEST_JWT_SECRET = "privacy-guard-spec-test-secret-not-for-production-32c";

process.env.ADMIN_CONSOLE_DOMAIN = "console.example.com";
process.env.MOBILE_PORTAL_DOMAIN = "m.example.com";
process.env.LANDING_DOMAIN = "example.com";
process.env.FEISHU_APP_ID = "cli_test_app_id";

function makeMember(overrides: Partial<Member> = {}): Member {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    name: "测试成员",
    studentId: `S-${id.slice(0, 8)}`,
    grade: "2024",
    major: null,
    phone: `1300000${id.slice(0, 4)}`,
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

// =====================================================================
// A. VisibilityScopeScannerService — 启动期扫描器
// =====================================================================

@Controller("scanner-ok")
class ScannerDecoratedController {
  @Get("public")
  @VisibilityScope("PUBLIC")
  publicRoute() {
    return { ok: true };
  }

  @Get("self")
  @VisibilityScope("SELF")
  selfRoute() {
    return { ok: true };
  }

  /** 非路由方法（无 `@Get`/`@Post` 等），扫描器必须忽略，不得误判为漏标注 */
  helperNotARoute(): string {
    return "not a route";
  }
}

@Controller("scanner-bad")
class ScannerUndecoratedController {
  @Get("leaky")
  leakyRoute() {
    return { shouldHaveBeenBlocked: true };
  }
}

async function buildScannerHarness(controllers: (new (...args: never[]) => unknown)[]) {
  const moduleRef = await Test.createTestingModule({
    imports: [DiscoveryModule],
    controllers,
    providers: [VisibilityScopeScannerService, MetadataScanner, Reflector],
  }).compile();
  return moduleRef.createNestApplication();
}

describe("A. VisibilityScopeScannerService（启动期扫描器）", () => {
  it("A1 全部路由已声明 @VisibilityScope 时，应用可正常启动", async () => {
    const app = await buildScannerHarness([ScannerDecoratedController]);
    await expect(app.init()).resolves.toBe(app);
    await app.close();
  });

  it("A2 存在未声明 @VisibilityScope 的路由时，应用启动直接报错阻止启动", async () => {
    const app = await buildScannerHarness([ScannerUndecoratedController]);
    await expect(app.init()).rejects.toThrow(MissingVisibilityScopeError);
    await expect(app.init()).rejects.toThrow(
      /ScannerUndecoratedController\.leakyRoute/,
    );
  });

  it("A3 非路由的普通方法（无 @Get/@Post 等）不触发误报", async () => {
    // ScannerDecoratedController.helperNotARoute 未标注 @VisibilityScope，
    // 但因为它不是 HTTP 路由方法，A1 已经验证过整体不报错；这里额外用
    // Scanner 的公开方法直接断言不在 violations 列表内，双重确认。
    const moduleRef = await Test.createTestingModule({
      imports: [DiscoveryModule],
      controllers: [ScannerDecoratedController],
      providers: [VisibilityScopeScannerService, MetadataScanner, Reflector],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    const scanner = moduleRef.get(VisibilityScopeScannerService);
    expect(() => scanner.assertAllRoutesDeclareVisibilityScope()).not.toThrow();
    await app.close();
  });
});

// =====================================================================
// B. VisibilityGuard — 请求期角色范围校验
// =====================================================================

@Controller("guard-stub")
@UseGuards(VisibilityGuard)
class GuardStubController {
  @Get("public")
  @VisibilityScope("PUBLIC")
  publicRoute() {
    return { ok: true };
  }

  @Get("self")
  @VisibilityScope("SELF")
  selfRoute() {
    return { ok: true };
  }

  @Get("dept-head-plus")
  @VisibilityScope("DH+")
  deptHeadPlus() {
    return { ok: true };
  }

  @Get("sa-only")
  @VisibilityScope("+SA")
  saOnly() {
    return { ok: true };
  }

  @Get("dept-head-or-sa")
  @VisibilityScope("DH+|+SA")
  deptHeadOrSa() {
    return { ok: true };
  }
}

/** 刻意不加 `@VisibilityScope`，用于验证 Guard 自身的纵深防御（未过扫描器场景） */
@Controller("guard-stub-unscanned")
@UseGuards(VisibilityGuard)
class GuardStubUndecoratedController {
  @Get("leaky")
  leakyRoute() {
    return { shouldHaveBeenBlocked: true };
  }
}

async function buildGuardHarness(
  controllers: (new (...args: never[]) => unknown)[],
): Promise<{ app: INestApplication; db: FakePrivacyDb; jwtService: JwtService }> {
  const db = new FakePrivacyDb();
  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers,
    providers: [
      VisibilityGuard,
      Reflector,
      { provide: getRepositoryToken(Member), useValue: new FakePrivacyMemberRepo(db) },
      {
        provide: getRepositoryToken(RoleAssignment),
        useValue: new FakePrivacyRoleAssignmentRepo(db),
      },
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  return { app, db, jwtService };
}

/**
 * 本组测试（B3 起）直接调用 `guard.canActivate()`，不经 HTTP + supertest
 * 走完整请求：`VisibilityGuard` 只关心 `request.user.memberId` 是否存在，
 * 不关心 JWT 校验本身（那是独立叠加的 `JwtAuthGuard` 的职责，
 * `auth.spec.ts`/`privacy.spec.ts` 已经覆盖真实 JWT 校验链路），这里只聚焦
 * 角色范围判断这一件事，用 `makeExecutionContext()` 构造最小上下文即可。
 */
describe("B. VisibilityGuard（请求期角色范围校验）", () => {
  it("B1 PUBLIC：未登录（无 user）也放行", async () => {
    const { app } = await buildGuardHarness([GuardStubController]);
    await request(app.getHttpServer()).get("/guard-stub/public").expect(200);
    await app.close();
  });

  it("B2 非 PUBLIC 且未登录 → 401 UNAUTHENTICATED", async () => {
    const { app } = await buildGuardHarness([GuardStubController]);
    await request(app.getHttpServer()).get("/guard-stub/self").expect(401);
    await app.close();
  });

  it("B3 SELF：任意已登录角色（含干事 ST）放行", async () => {
    const { app, db } = await buildGuardHarness([GuardStubController]);
    const staff = makeMember({ baseRole: "staff" });
    db.members.push(staff);
    const guard = app.get(VisibilityGuard);
    const context = makeExecutionContext(GuardStubController, "selfRoute", staff.id);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    await app.close();
  });

  it("B4 DH+：ST 拒绝，DH 放行，IC 放行", async () => {
    const { app, db } = await buildGuardHarness([GuardStubController]);
    const staff = makeMember({ baseRole: "staff" });
    const deptHead = makeMember({ baseRole: "department_head" });
    const chair = makeMember({ baseRole: "chair" });
    db.members.push(staff, deptHead, chair);
    const guard = app.get(VisibilityGuard);

    await expect(
      guard.canActivate(makeExecutionContext(GuardStubController, "deptHeadPlus", staff.id)),
    ).rejects.toThrow();
    await expect(
      guard.canActivate(
        makeExecutionContext(GuardStubController, "deptHeadPlus", deptHead.id),
      ),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(makeExecutionContext(GuardStubController, "deptHeadPlus", chair.id)),
    ).resolves.toBe(true);
    await app.close();
  });

  it(
    "B4b GAP-C1-SA-badge 核查（docs/14 §4 台账）：bare 'DH+' 不因持有 +SA 叠加角色而放宽——" +
      "真实主席（baseRole='chair'）已经在 B4 通过（映射 IC，rank 天然 ≥ DH，无需 +SA）；" +
      "本用例针对台账里另一种情形——base role 不够 rank 但叠加了 +SA 的成员（如" +
      "『staff+system_admin』技术管理员，roleCodes=['ST','+SA']）——确认其在纯 " +
      "'DH+' token（不含 '|+SA'）上仍被拒绝，这是既有设计（《接口设计》§1.5 " +
      "\"+SA 作用域限定系统配置\"，`role-assignment.entity.ts` 头部注释\"部长/主席/" +
      "指导老师是 Member.baseRole 固定属性，禁止走本表\"），不是本卡要放宽的缺口——" +
      "需要 SA 例外的端点必须显式声明 'DH+|+SA'（`privacy.controller.ts`/" +
      "`equipment.controller.ts`/`bot-action-log.controller.ts` 已如此做）。",
    async () => {
      const { app, db } = await buildGuardHarness([GuardStubController]);
      const staffWithSA = makeMember({ baseRole: "staff" });
      db.members.push(staffWithSA);
      db.roleAssignments.push(
        makeRoleAssignment({ memberId: staffWithSA.id, roleType: "system_admin" }),
      );
      const guard = app.get(VisibilityGuard);

      await expect(
        guard.canActivate(
          makeExecutionContext(GuardStubController, "deptHeadPlus", staffWithSA.id),
        ),
      ).rejects.toThrow();
      await app.close();
    },
  );

  it("B5 +SA：仅持有 system_admin 叠加角色放行，DH 本身不放行", async () => {
    const { app, db } = await buildGuardHarness([GuardStubController]);
    const deptHead = makeMember({ baseRole: "department_head" });
    const staffAdmin = makeMember({ baseRole: "staff" });
    db.members.push(deptHead, staffAdmin);
    db.roleAssignments.push(
      makeRoleAssignment({ memberId: staffAdmin.id, roleType: "system_admin" }),
    );
    const guard = app.get(VisibilityGuard);

    await expect(
      guard.canActivate(makeExecutionContext(GuardStubController, "saOnly", deptHead.id)),
    ).rejects.toThrow();
    await expect(
      guard.canActivate(makeExecutionContext(GuardStubController, "saOnly", staffAdmin.id)),
    ).resolves.toBe(true);
    await app.close();
  });

  it("B6 DH+|+SA（GET /audit-logs 真实场景）：ST 拒绝，DH/IC/+SA 均放行", async () => {
    const { app, db } = await buildGuardHarness([GuardStubController]);
    const staff = makeMember({ baseRole: "staff" });
    const deptHead = makeMember({ baseRole: "department_head" });
    const staffAdmin = makeMember({ baseRole: "staff" });
    db.members.push(staff, deptHead, staffAdmin);
    db.roleAssignments.push(
      makeRoleAssignment({ memberId: staffAdmin.id, roleType: "system_admin" }),
    );
    const guard = app.get(VisibilityGuard);

    await expect(
      guard.canActivate(makeExecutionContext(GuardStubController, "deptHeadOrSa", staff.id)),
    ).rejects.toThrow();
    await expect(
      guard.canActivate(
        makeExecutionContext(GuardStubController, "deptHeadOrSa", deptHead.id),
      ),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(
        makeExecutionContext(GuardStubController, "deptHeadOrSa", staffAdmin.id),
      ),
    ).resolves.toBe(true);
    await app.close();
  });

  it("B7 纵深防御：请求期发现完全未声明 @VisibilityScope 的路由，直接拒绝（不依赖扫描器已经拦截过）", async () => {
    const { app, db } = await buildGuardHarness([GuardStubUndecoratedController]);
    const staff = makeMember({ baseRole: "staff" });
    db.members.push(staff);
    const guard = app.get(VisibilityGuard);
    await expect(
      guard.canActivate(
        makeExecutionContext(GuardStubUndecoratedController, "leakyRoute", staff.id),
      ),
    ).rejects.toThrow();
    await app.close();
  });
});

// =====================================================================
// C. AuditInterceptor — 越权访问必须同请求写审计，否则拒绝返回数据
// =====================================================================

@Controller("audit-stub")
@UseInterceptors(AuditInterceptor)
class AuditStubController {
  constructor(private readonly privacyService: PrivacyService) {}

  @Get("no-audit-required")
  @VisibilityScope("PUBLIC")
  noAuditRequired() {
    return { secret: "不敏感数据" };
  }

  @Get("missing-audit")
  @VisibilityScope("PUBLIC", { auditRequired: true })
  missingAudit() {
    // 越权查询场景但"忘记"写审计——Interceptor 必须拦截，数据不得送达客户端
    return { secret: "他人对话记录原文" };
  }

  @Get("with-audit")
  @VisibilityScope("PUBLIC", { auditRequired: true })
  async withAudit(@Req() req: unknown) {
    await this.privacyService.recordAuditLogAndMark(
      {
        actorMemberId: randomUUID(),
        actionType: "view_other_member_data",
        targetEntityType: "ConversationMessage",
        targetEntityId: "conv-1",
        targetMemberId: randomUUID(),
        justification: "纠纷排查",
      },
      req,
    );
    return { secret: "他人对话记录原文" };
  }
}

async function buildAuditInterceptorHarness() {
  const db = new FakePrivacyDb();
  const moduleRef = await Test.createTestingModule({
    controllers: [AuditStubController],
    providers: [
      PrivacyService,
      AuditInterceptor,
      Reflector,
      { provide: getRepositoryToken(AuditLog), useValue: new FakeAuditLogRepo(db) },
      {
        provide: getRepositoryToken(DataRetentionConfig),
        useValue: new FakeDataRetentionConfigRepo(db),
      },
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return { app, db };
}

describe("C. AuditInterceptor（越权访问必须同请求写审计）", () => {
  it("C1 auditRequired=false 的端点原样透传，不要求任何审计写入", async () => {
    const { app } = await buildAuditInterceptorHarness();
    const res = await request(app.getHttpServer())
      .get("/audit-stub/no-audit-required")
      .expect(200);
    expect(res.body.secret).toBe("不敏感数据");
    await app.close();
  });

  it("C2 auditRequired=true 但未写审计 → 拒绝返回数据（403 FORBIDDEN_VISIBILITY）", async () => {
    const { app, db } = await buildAuditInterceptorHarness();
    const res = await request(app.getHttpServer())
      .get("/audit-stub/missing-audit")
      .expect(403);
    expect(res.body.error?.code).toBe("FORBIDDEN_VISIBILITY");
    expect(res.body.secret).toBeUndefined(); // 数据确实没有送达
    expect(db.auditLogs).toHaveLength(0);
    await app.close();
  });

  it("C3 auditRequired=true 且已调用 recordAuditLogAndMark() → 正常放行原数据", async () => {
    const { app, db } = await buildAuditInterceptorHarness();
    const res = await request(app.getHttpServer())
      .get("/audit-stub/with-audit")
      .expect(200);
    expect(res.body.secret).toBe("他人对话记录原文");
    expect(db.auditLogs).toHaveLength(1);
    expect(db.auditLogs[0]?.actionType).toBe("view_other_member_data");
    await app.close();
  });
});

// =====================================================================
// D. 危险区判据本体：以"干事"角色 mock token 跑一遍当前已存在的全部 API
//    端点（auth/ 7 个 + privacy/ 4 个），确认无法看到他人数据。
// =====================================================================

async function buildFullApiHarness() {
  const db = new FakeDb();
  const redis = new RedisMock();
  const feishuClient = new FakeFeishuHttpClient({});
  const privacyDb = new FakePrivacyDb();

  const moduleRef = await Test.createTestingModule({
    imports: [
      DiscoveryModule,
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [AuthController, PrivacyController],
    providers: [
      // auth/
      AuthService,
      JwtStrategy,
      FeishuOAuthStrategy,
      TokenBlacklistService,
      LoginRateLimiterService,
      OAuthStateStore,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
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
      { provide: getRepositoryToken(InviteCode), useValue: new FakeInviteCodeRepo(db) },
      // privacy/（角色判断复用同一批 Member/RoleAssignment fake，
      // AuditLog/DataRetentionConfig 用独立的 privacy fake db 即可，
      // 两套实体之间没有交叉引用）
      PrivacyService,
      VisibilityGuard,
      VisibilityScopeScannerService,
      MetadataScanner,
      { provide: getRepositoryToken(AuditLog), useValue: new FakeAuditLogRepo(privacyDb) },
      {
        provide: getRepositoryToken(DataRetentionConfig),
        useValue: new FakeDataRetentionConfigRepo(privacyDb),
      },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init(); // 扫描器在此跑一遍：11 个端点全部已声明 @VisibilityScope，不应报错
  const jwtService = moduleRef.get(JwtService);
  return { app, db, privacyDb, jwtService };
}

describe("D. 危险区判据：干事角色跑一遍当前全部 API 端点，确认无法看到他人数据", () => {
  it("应用可正常启动（11 个端点均已声明 @VisibilityScope，扫描器不报错）", async () => {
    const { app } = await buildFullApiHarness();
    await app.close();
  });

  it("干事（ST）逐一访问 auth/ 全部 7 个端点：公开端点正常响应，SELF 端点只返回自己的数据", async () => {
    const { app, db, jwtService } = await buildFullApiHarness();
    const self = makeMember({ baseRole: "staff" });
    const other = makeMember({ baseRole: "staff" });
    db.members.push(self, other);
    const token = await jwtService.signAsync({ sub: self.id }, { jwtid: randomUUID() });

    // 1) GET /auth/feishu/authorize-url — PUBLIC
    await request(app.getHttpServer()).get("/auth/feishu/authorize-url").expect(200);

    // 2) GET /auth/feishu/callback — PUBLIC（查无绑定，返回 needsRegistration）
    const callbackRes = await request(app.getHttpServer()).get(
      "/auth/feishu/callback?code=nope&state=nope",
    );
    expect([200, 400]).toContain(callbackRes.status);

    // 3) POST /auth/invite-code/validate — PUBLIC
    await request(app.getHttpServer())
      .post("/auth/invite-code/validate")
      .send({ codeValue: "NOPE" })
      .expect(200);

    // 4) POST /auth/invite-code/register — PUBLIC（邀请码不存在，409，不产生任何成员数据泄露）
    await request(app.getHttpServer())
      .post("/auth/invite-code/register")
      .send({
        codeValue: "NOPE",
        name: "路人",
        studentId: "S-nope",
        phone: "13900000000",
        email: "nope@example.com",
        password: "password123",
        department: "photo",
      })
      .expect(409);

    // 5) POST /auth/login — PUBLIC（走统一错误文案，不泄露账号是否存在）
    await request(app.getHttpServer())
      .post("/auth/login")
      .send({ identifier: "nobody@example.com", password: "wrong" })
      .expect(400);

    // 6) GET /auth/me — SELF：只能看到自己
    const meRes = await request(app.getHttpServer())
      .get("/auth/me")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    // 《接口》§1.3 的 `{data, meta}` 信封尚未落地全局 Interceptor（见
    // `../auth/http-error.util.ts` 头部注释），`auth.service.ts` 直接返回
    // `{member, roles}`，此处按其真实响应形状断言。
    expect(meRes.body.member.id).toBe(self.id);
    expect(meRes.body.member.id).not.toBe(other.id);

    // 7) POST /auth/logout — SELF
    await request(app.getHttpServer())
      .post("/auth/logout")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    await app.close();
  });

  it("干事（ST）访问 privacy/ 4 个端点：均无法看到他人数据/越权配置", async () => {
    const { app, db, privacyDb, jwtService } = await buildFullApiHarness();
    const self = makeMember({ baseRole: "staff" });
    const other = makeMember({ baseRole: "staff" });
    const deptHead = makeMember({ baseRole: "department_head" });
    db.members.push(self, other, deptHead);
    privacyDb.auditLogs.push({
      id: randomUUID(),
      actorMemberId: deptHead.id,
      actionType: "view_other_member_data",
      targetEntityType: "ConversationMessage",
      targetEntityId: "conv-other",
      targetMemberId: other.id,
      justification: "纠纷排查-other",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as AuditLog);
    const token = await jwtService.signAsync({ sub: self.id }, { jwtid: randomUUID() });

    // GET /audit-logs — DH+|+SA，ST 拒绝
    await request(app.getHttpServer())
      .get("/audit-logs")
      .set("Authorization", `Bearer ${token}`)
      .expect(403);

    // GET /privacy/retention-config — +SA，ST 拒绝
    await request(app.getHttpServer())
      .get("/privacy/retention-config")
      .set("Authorization", `Bearer ${token}`)
      .expect(403);

    // PATCH /privacy/retention-config/:dataCategory — +SA，ST 拒绝
    await request(app.getHttpServer())
      .patch("/privacy/retention-config/timetable")
      .set("Authorization", `Bearer ${token}`)
      .send({ retentionDays: 10, cleanupAction: "anonymize" })
      .expect(403);

    // GET /privacy/audit-self-check — SELF，只能看到与自己相关的记录
    // （db 中只有涉及 other 的记录，self 应该得到空列表，而不是看到 other 的记录）
    const selfCheckRes = await request(app.getHttpServer())
      .get("/privacy/audit-self-check")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    expect(selfCheckRes.body).toHaveLength(0);

    await app.close();
  });
});

/** 构造一个足够 `VisibilityGuard.canActivate()` 使用的最小 `ExecutionContext` */
function makeExecutionContext(
  controllerClass: new (...args: never[]) => unknown,
  handlerName: string,
  memberId?: string,
) {
  const handler = (controllerClass.prototype as Record<string, unknown>)[
    handlerName
  ] as (...args: unknown[]) => unknown;
  const request: { user?: { memberId: string } } & Record<string, unknown> = {};
  if (memberId) {
    request.user = { memberId };
  }
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
    getHandler: () => handler,
    getClass: () => controllerClass,
    getArgs: () => [],
    getArgByIndex: () => undefined,
    getType: () => "http",
    switchToRpc: () => {
      throw new Error("not supported in test stub");
    },
    switchToWs: () => {
      throw new Error("not supported in test stub");
    },
  } as unknown as import("@nestjs/common").ExecutionContext;
}
