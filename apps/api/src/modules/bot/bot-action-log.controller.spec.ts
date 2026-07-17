// `bot-action-log.controller.spec.ts` — BOT-RISKGATE 卡红-3 验证：管理端
// rollback 端点的权限门（`@VisibilityScope("DH+|+SA")`）真实生效，不是
// 只声明未接线。`VisibilityGuard` 通用角色判定逻辑本身已由
// `../privacy/privacy-guard.spec.ts` B4/B5/B6 覆盖（`DH+|+SA` 表达式的
// 拒绝/放行矩阵），本文件复用同一套 fake repo，只额外验证"这个具体端点"
// 确实挂了该 guard、ST 角色确实被拒绝、DH 角色确实放行——不重复造轮子
// 重测 VisibilityGuard 内部逻辑本身。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { ExecutionContext, ForbiddenException, INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { BotActionLogController } from "./bot-action-log.controller";
import { BotActionRollbackService } from "./orchestrator/bot-action-rollback.service";
import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { VISIBILITY_SCOPE_KEY } from "../privacy/decorators/visibility-scope.decorator";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import {
  FakeMemberRepo,
  FakePrivacyDb,
  FakeRoleAssignmentRepo,
} from "../privacy/test-support/fake-privacy-db";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

function makeMember(overrides: Partial<Member> = {}): Member {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    name: "测试管理员",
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

function makeExecutionContext(memberId: string | undefined, handlerName: string): ExecutionContext {
  const request = { user: memberId ? { memberId } : undefined };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => BotActionLogController.prototype[handlerName as "rollback"],
    getClass: () => BotActionLogController,
  } as unknown as ExecutionContext;
}

describe("BOT-RISKGATE 红-3：POST /bot/action-logs/:id/rollback 权限门", () => {
  let guard: VisibilityGuard;
  let db: FakePrivacyDb;

  beforeEach(async () => {
    db = new FakePrivacyDb();
    const moduleRef = await Test.createTestingModule({
      providers: [
        VisibilityGuard,
        Reflector,
        { provide: getRepositoryToken(Member), useValue: new FakeMemberRepo(db) },
        { provide: getRepositoryToken(RoleAssignment), useValue: new FakeRoleAssignmentRepo(db) },
      ],
    }).compile();
    guard = moduleRef.get(VisibilityGuard);
  });

  it("rollback() 方法确实标注了 @VisibilityScope('DH+|+SA')（不是遗漏未标注）", () => {
    const reflector = new Reflector();
    const scope = reflector.get(
      VISIBILITY_SCOPE_KEY,
      BotActionLogController.prototype.rollback,
    );
    expect(scope).toBe("DH+|+SA");
  });

  it("ST（干事，无叠加角色）调用 rollback 端点 → 403 FORBIDDEN_ROLE，不放行", async () => {
    const member = makeMember({ baseRole: "staff" });
    db.members.push(member);
    // 无 RoleAssignment：纯 ST 基础角色，无 DH/IC/+SA 叠加。

    const context = makeExecutionContext(member.id, "rollback");
    await expect(guard.canActivate(context)).rejects.toThrow(ForbiddenException);
  });

  it("DH（部长）调用 rollback 端点 → 放行（DH+ 判据满足）", async () => {
    const member = makeMember({ baseRole: "department_head" });
    db.members.push(member);

    const context = makeExecutionContext(member.id, "rollback");
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it("纯 +SA（干事叠加系统管理员角色，无 DH 基础角色）调用 rollback 端点 → 放行（+SA 判据满足）", async () => {
    const member = makeMember({ baseRole: "staff" });
    db.members.push(member);
    db.roleAssignments.push(
      makeRoleAssignment({ memberId: member.id, roleType: "system_admin" }),
    );

    const context = makeExecutionContext(member.id, "rollback");
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });
});

describe("BOT-RISKGATE 红-3：BotActionLogController 薄路由", () => {
  it("rollback() 把 req.user.memberId 作为 operatorMemberId 传给 BotActionRollbackService（不信任客户端自报，仅从已鉴权 JWT 解析）", async () => {
    const rollbackSpy = jest.fn(async () => ({
      botActionLogId: "log-1",
      status: "rolled_back" as const,
      rollbackExecutedAt: new Date(),
    }));
    const controller = new BotActionLogController({
      rollback: rollbackSpy,
    } as unknown as BotActionRollbackService);

    await controller.rollback(
      { user: { memberId: "operator-member-id" } } as never,
      "log-1",
    );

    expect(rollbackSpy).toHaveBeenCalledWith("log-1", "operator-member-id");
  });
});

// C-INPUT（docs/17 波C 表格）：`POST /bot/action-logs/:id/rollback` 此前
// `:id` 零校验，非 UUID 字符串会被 `BotActionRollbackService` 内部查询原样
// 拼进 SQL 触发 Postgres 22P02 500。上面两个 describe 都不经过真实 HTTP
// 管线（一个只测 Guard、一个直接 `new Controller()` 绕开了 Pipe 装配），
// 本 describe 单独起一个真实 boot 的 HTTP harness 来验证 `UuidParamPipe`
// 确实挂在了这个路由上。
describe("C-INPUT：POST /bot/action-logs/:id/rollback 非 UUID → 400", () => {
  const TEST_JWT_SECRET = "bot-action-log-spec-test-secret-not-for-prod-32c";

  async function issueToken(jwtService: JwtService, memberId: string): Promise<string> {
    return jwtService.signAsync({ sub: memberId }, { jwtid: randomUUID() });
  }

  function makeMember(overrides: Partial<Member> = {}): Member {
    const id = overrides.id ?? randomUUID();
    return {
      id,
      name: "测试部长",
      studentId: `S-${id.slice(0, 8)}`,
      grade: "2024",
      major: null,
      phone: `139${id.replace(/-/g, "").slice(0, 8)}`,
      email: null,
      department: "photo",
      baseRole: "department_head",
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

  it("[异常] 非 UUID 的 :id → 400 VALIDATION_FAILED（不是 500），rollback service 未被调用", async () => {
    const db = new FakePrivacyDb();
    const redis = new RedisMock();
    const deptHead = makeMember();
    db.members.push(deptHead);

    const rollbackSpy = jest.fn();
    const moduleRef = await Test.createTestingModule({
      imports: [
        PassportModule,
        JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
      ],
      controllers: [BotActionLogController],
      providers: [
        { provide: BotActionRollbackService, useValue: { rollback: rollbackSpy } },
        VisibilityGuard,
        JwtStrategy,
        TokenBlacklistService,
        { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
        { provide: REDIS_CLIENT, useValue: redis },
        { provide: getRepositoryToken(Member), useValue: new FakeMemberRepo(db) },
        { provide: getRepositoryToken(RoleAssignment), useValue: new FakeRoleAssignmentRepo(db) },
      ],
    }).compile();

    const app: INestApplication = moduleRef.createNestApplication();
    await app.init();
    try {
      const jwtService = moduleRef.get(JwtService);
      const token = await issueToken(jwtService, deptHead.id);

      const res = await request(app.getHttpServer())
        .post("/bot/action-logs/not-a-uuid/rollback")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
      expect(rollbackSpy).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
