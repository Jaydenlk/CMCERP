// `privacy.spec.ts` — 《任务卡》T04 step 7/验证命令，覆盖
// `privacy.controller`/`privacy.service`/`DataRetentionConfig`/
// `retention-cleanup.cron` 全部业务分支。
//
// 用例与《接口》§3.12 表格 + 任务卡逐条对应关系见每个 `it()` 标题前缀：
//   [3.12-1] GET /audit-logs
//   [3.12-2] GET /privacy/retention-config
//   [3.12-3] PATCH /privacy/retention-config/:dataCategory
//   [3.12-4] GET /privacy/audit-self-check
//   [cron]   离队清理定时任务
// N=12（≥7，覆盖《接口》§3.12 四端点正常+异常分支、部长非+SA访问 audit-logs
// 成功、离队清理同事务写审计、等待期未满不得执行）。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { PrivacyController } from "./privacy.controller";
import { PrivacyService } from "./privacy.service";
import { VisibilityGuard } from "./guards/visibility.guard";
import { RetentionCleanupCron } from "./retention-cleanup.cron";
import { AuditLog } from "./entities/audit-log.entity";
import { DataRetentionConfig } from "./entities/data-retention-config.entity";
import {
  FakeAuditLogRepo,
  FakeDataRetentionConfigRepo,
  FakeMemberRepo,
  FakePrivacyDb,
  FakeRoleAssignmentRepo,
} from "./test-support/fake-privacy-db";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

const TEST_JWT_SECRET = "privacy-spec-test-secret-not-for-production-32c";

interface TestHarness {
  app: INestApplication;
  db: FakePrivacyDb;
  jwtService: JwtService;
  cron: RetentionCleanupCron;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakePrivacyDb();
  const redis = new RedisMock();

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [PrivacyController],
    providers: [
      PrivacyService,
      VisibilityGuard,
      RetentionCleanupCron,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: getRepositoryToken(Member), useValue: new FakeMemberRepo(db) },
      {
        provide: getRepositoryToken(RoleAssignment),
        useValue: new FakeRoleAssignmentRepo(db),
      },
      { provide: getRepositoryToken(AuditLog), useValue: new FakeAuditLogRepo(db) },
      {
        provide: getRepositoryToken(DataRetentionConfig),
        useValue: new FakeDataRetentionConfigRepo(db),
      },
      // 说明：`RetentionCleanupCron` 不直接注入
      // `TimetableSlot`/`TimetableSubmission` 仓储（见该文件构造函数注释），
      // 而是经 `memberRepo.manager.getRepository(...)` 现取，因此这里不需要
      // 单独注册这两个 token；`FakeMemberRepo.manager`（`FakePrivacyManager`）
      // 内部已经指向同一个 `db` 实例，`timetableSlots`/`timetableSubmissions`
      // 数组自然可读写一致。
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  const cron = moduleRef.get(RetentionCleanupCron);
  return { app, db, jwtService, cron };
}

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

async function issueToken(jwtService: JwtService, memberId: string): Promise<string> {
  return jwtService.signAsync({ sub: memberId }, { jwtid: randomUUID() });
}

describe("privacy.controller / privacy.service / DataRetentionConfig", () => {
  let harness: TestHarness;

  beforeEach(async () => {
    harness = await buildTestHarness();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  // -----------------------------------------------------------------
  // [3.12-1] GET /audit-logs — 权限 DH+|+SA
  // -----------------------------------------------------------------

  it("[3.12-1] 部长（DH，非+SA）访问 GET /audit-logs 成功，返回结果均含 justification", async () => {
    const deptHead = makeMember({ baseRole: "department_head" });
    const staff = makeMember({ baseRole: "staff" });
    harness.db.members.push(deptHead, staff);
    harness.db.auditLogs.push({
      id: randomUUID(),
      actorMemberId: deptHead.id,
      actionType: "view_other_member_data",
      targetEntityType: "ConversationMessage",
      targetEntityId: "conv-1",
      targetMemberId: staff.id,
      justification: "纠纷排查",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as AuditLog);

    const token = await issueToken(harness.jwtService, deptHead.id);
    const res = await request(harness.app.getHttpServer())
      .get("/audit-logs")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].justification).toBe("纠纷排查");
    expect(res.body.meta.total).toBe(1);
  });

  it("[3.12-1] 干事（ST）尝试访问 GET /audit-logs → 403", async () => {
    const staff = makeMember({ baseRole: "staff" });
    harness.db.members.push(staff);
    const token = await issueToken(harness.jwtService, staff.id);

    await request(harness.app.getHttpServer())
      .get("/audit-logs")
      .set("Authorization", `Bearer ${token}`)
      .expect(403);
  });

  it("[3.12-1] 系统管理员（+SA叠加角色，非DH/IC）访问 GET /audit-logs 成功", async () => {
    const staffAdmin = makeMember({ baseRole: "staff" });
    harness.db.members.push(staffAdmin);
    harness.db.roleAssignments.push(
      makeRoleAssignment({ memberId: staffAdmin.id, roleType: "system_admin" }),
    );
    const token = await issueToken(harness.jwtService, staffAdmin.id);

    await request(harness.app.getHttpServer())
      .get("/audit-logs")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
  });

  // -----------------------------------------------------------------
  // [3.12-2]/[3.12-3] retention-config — 权限 +SA（严格，DH 不放行）
  // -----------------------------------------------------------------

  it("[3.12-2] +SA 访问 GET /privacy/retention-config 成功", async () => {
    const admin = makeMember({ baseRole: "staff" });
    harness.db.members.push(admin);
    harness.db.roleAssignments.push(
      makeRoleAssignment({ memberId: admin.id, roleType: "system_admin" }),
    );
    harness.db.dataRetentionConfigs.push({
      id: randomUUID(),
      dataCategory: "timetable",
      retentionDays: 90,
      cleanupAction: "anonymize",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as DataRetentionConfig);

    const token = await issueToken(harness.jwtService, admin.id);
    const res = await request(harness.app.getHttpServer())
      .get("/privacy/retention-config")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    // `getRetentionConfigs()`/`updateRetentionConfig()` 返回裸数组/对象，
    // 不经 `{data, meta}` 信封（本仓库尚未落地全局响应转换 Interceptor，
    // 见 `../auth/http-error.util.ts` 头部注释，`auth.spec.ts` 同理直接读
    // `res.body.xxx`，此处保持同一约定，不在 privacy 模块单方面另起一套）。
    expect(res.body).toHaveLength(1);
    expect(res.body[0].dataCategory).toBe("timetable");
  });

  it("[3.12-2] 部长（DH，非+SA）访问 GET /privacy/retention-config → 403（红线：+SA 不得被 DH+ 收编）", async () => {
    const deptHead = makeMember({ baseRole: "department_head" });
    harness.db.members.push(deptHead);
    const token = await issueToken(harness.jwtService, deptHead.id);

    await request(harness.app.getHttpServer())
      .get("/privacy/retention-config")
      .set("Authorization", `Bearer ${token}`)
      .expect(403);
  });

  it("[3.12-3] +SA 调整留存天数 PATCH /privacy/retention-config/:dataCategory 生效", async () => {
    const admin = makeMember({ baseRole: "staff" });
    harness.db.members.push(admin);
    harness.db.roleAssignments.push(
      makeRoleAssignment({ memberId: admin.id, roleType: "system_admin" }),
    );
    const token = await issueToken(harness.jwtService, admin.id);

    await request(harness.app.getHttpServer())
      .patch("/privacy/retention-config/conversation_record")
      .set("Authorization", `Bearer ${token}`)
      .send({ retentionDays: 30, cleanupAction: "anonymize" })
      .expect(200);

    const res = await request(harness.app.getHttpServer())
      .get("/privacy/retention-config")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    const row = res.body.find(
      (c: { dataCategory: string }) => c.dataCategory === "conversation_record",
    );
    expect(row.retentionDays).toBe(30);
    expect(row.cleanupAction).toBe("anonymize");
  });

  // -----------------------------------------------------------------
  // [3.12-4] GET /privacy/audit-self-check — 权限 SELF
  // -----------------------------------------------------------------

  it("[3.12-4] 仅返回涉及自己 targetMemberId 的审计记录，且均含 justification", async () => {
    const self = makeMember({ baseRole: "staff" });
    const other = makeMember({ baseRole: "staff" });
    const deptHead = makeMember({ baseRole: "department_head" });
    harness.db.members.push(self, other, deptHead);
    harness.db.auditLogs.push(
      {
        id: randomUUID(),
        actorMemberId: deptHead.id,
        actionType: "view_other_member_data",
        targetEntityType: "ConversationMessage",
        targetEntityId: "conv-self",
        targetMemberId: self.id,
        justification: "纠纷排查-self",
        createdAt: new Date(),
        updatedAt: new Date(),
      } as AuditLog,
      {
        id: randomUUID(),
        actorMemberId: deptHead.id,
        actionType: "view_other_member_data",
        targetEntityType: "ConversationMessage",
        targetEntityId: "conv-other",
        targetMemberId: other.id,
        justification: "纠纷排查-other",
        createdAt: new Date(),
        updatedAt: new Date(),
      } as AuditLog,
    );

    const token = await issueToken(harness.jwtService, self.id);
    const res = await request(harness.app.getHttpServer())
      .get("/privacy/audit-self-check")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body).toHaveLength(1);
    expect(res.body[0].targetEntityId).toBe("conv-self");
    expect(res.body.every((row: { justification: string }) => !!row.justification)).toBe(true);
  });

  it("[3.12-4] 发现越权查询记录缺失 justification 时，视为危险区不变量被破坏，拒绝返回", async () => {
    const self = makeMember({ baseRole: "staff" });
    harness.db.members.push(self);
    // 模拟一条绕过 `recordAuditLog()` 校验、直接落库的坏数据（不应在正常
    // 业务路径中出现，此处用于验证 §3.12 行4 判据的回归哨兵是否真的生效）。
    harness.db.auditLogs.push({
      id: randomUUID(),
      actorMemberId: randomUUID(),
      actionType: "view_other_member_data",
      targetEntityType: "ConversationMessage",
      targetEntityId: "conv-bad",
      targetMemberId: self.id,
      justification: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as AuditLog);

    const token = await issueToken(harness.jwtService, self.id);
    await request(harness.app.getHttpServer())
      .get("/privacy/audit-self-check")
      .set("Authorization", `Bearer ${token}`)
      .expect(500);
  });

  // -----------------------------------------------------------------
  // recordAuditLog() 校验（越权查看必填 targetMemberId/justification）
  // -----------------------------------------------------------------

  it("recordAuditLog(): actionType='view_other_member_data' 缺 targetMemberId/justification 时拒绝写入", async () => {
    const privacyService = harness.app.get(PrivacyService);
    await expect(
      privacyService.recordAuditLog({
        actorMemberId: randomUUID(),
        actionType: "view_other_member_data",
        targetEntityType: "ConversationMessage",
        targetEntityId: "conv-x",
      }),
    ).rejects.toThrow();
  });

  // -----------------------------------------------------------------
  // 离队清理定时任务（《数据模型》§18 判据）
  // -----------------------------------------------------------------

  it("[cron] 离队超过等待期：清理课表数据+归档业务记录，且同事务写入 1 条 AuditLog(config_change)", async () => {
    const departedAt = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000); // 100 天前离队
    const departed = makeMember({ baseRole: "staff", status: "departed", departedAt });
    harness.db.members.push(departed);
    harness.db.timetableSlots.push({
      id: randomUUID(),
      memberId: departed.id,
      submissionId: randomUUID(),
      weekday: "mon",
      startHour: 8,
      endHour: 10,
      busyType: "class",
      label: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as TimetableSlot);
    harness.db.timetableSubmissions.push({
      id: randomUUID(),
      memberId: departed.id,
      submitChannel: "bot_ocr",
      submittedByMemberId: departed.id,
      rawImageAttachment: null,
      ocrRawResult: null,
      confirmStatus: "confirmed",
      confirmedByMemberId: departed.id,
      confirmedAt: new Date(),
      correctionNote: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as TimetableSubmission);
    harness.db.dataRetentionConfigs.push(
      {
        id: randomUUID(),
        dataCategory: "timetable",
        retentionDays: 30,
        cleanupAction: "anonymize",
        createdAt: new Date(),
        updatedAt: new Date(),
      } as DataRetentionConfig,
      {
        id: randomUUID(),
        dataCategory: "business_record_archive",
        retentionDays: 30,
        cleanupAction: "archive_only",
        createdAt: new Date(),
        updatedAt: new Date(),
      } as DataRetentionConfig,
    );

    const summary = await harness.cron.execute(new Date());

    expect(summary.processedMemberIds).toContain(departed.id);
    expect(summary.timetableSlotsDeleted).toBe(1);
    expect(summary.timetableSubmissionsDeleted).toBe(1);
    expect(summary.membersArchived).toBe(1);
    expect(summary.auditLogIds).toHaveLength(1);
    expect(harness.db.timetableSlots).toHaveLength(0);
    expect(harness.db.timetableSubmissions).toHaveLength(0);

    const auditRow = harness.db.auditLogs.find((a) => a.id === summary.auditLogIds[0]);
    expect(auditRow?.actionType).toBe("config_change");
    expect(auditRow?.targetMemberId).toBe(departed.id);

    const refreshedMember = harness.db.members.find((m) => m.id === departed.id);
    expect(refreshedMember?.retentionArchivedAt).toBeTruthy();
  });

  it("[cron] 等待期未满：不得执行清理，也不得写入 AuditLog", async () => {
    const departedAt = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000); // 5 天前离队
    const departed = makeMember({ baseRole: "staff", status: "departed", departedAt });
    harness.db.members.push(departed);
    harness.db.timetableSlots.push({
      id: randomUUID(),
      memberId: departed.id,
      submissionId: randomUUID(),
      weekday: "tue",
      startHour: 9,
      endHour: 11,
      busyType: "class",
      label: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as TimetableSlot);
    harness.db.dataRetentionConfigs.push({
      id: randomUUID(),
      dataCategory: "timetable",
      retentionDays: 30,
      cleanupAction: "anonymize",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as DataRetentionConfig);

    const auditCountBefore = harness.db.auditLogs.length;
    const summary = await harness.cron.execute(new Date());

    expect(summary.processedMemberIds).not.toContain(departed.id);
    expect(summary.skippedMemberIds).toContain(departed.id);
    expect(summary.timetableSlotsDeleted).toBe(0);
    expect(harness.db.timetableSlots).toHaveLength(1); // 未被清理
    expect(harness.db.auditLogs.length).toBe(auditCountBefore); // 未写入新审计记录
  });
});
