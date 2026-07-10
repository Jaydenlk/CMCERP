// `bot-action-log.controller.spec.ts` — BOT-RISKGATE 卡红-3 验证：管理端
// rollback 端点的权限门（`@VisibilityScope("DH+|+SA")`）真实生效，不是
// 只声明未接线。`VisibilityGuard` 通用角色判定逻辑本身已由
// `../privacy/privacy-guard.spec.ts` B4/B5/B6 覆盖（`DH+|+SA` 表达式的
// 拒绝/放行矩阵），本文件复用同一套 fake repo，只额外验证"这个具体端点"
// 确实挂了该 guard、ST 角色确实被拒绝、DH 角色确实放行——不重复造轮子
// 重测 VisibilityGuard 内部逻辑本身。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { ExecutionContext, ForbiddenException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";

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
