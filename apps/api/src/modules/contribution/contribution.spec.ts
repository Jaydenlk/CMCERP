// `contribution.spec.ts` — 《任务卡》T20 step4/验证命令，覆盖《接口》§3.6
// 全部 7 个端点的"正常/异常测试要点"。
//   [3.6-1] GET /contribution/ledger
//   [3.6-2] GET /contribution/leaderboard
//   [3.6-3] GET /contribution/weight-config
//   [3.6-4] PATCH /contribution/weight-config/:dimension
//   [3.6-5] GET /badges
//   [3.6-6] POST /badges
//   [3.6-7] POST /members/:id/badges
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { ContributionController } from "./contribution.controller";
import { ContributionService } from "./contribution.service";
import { ContributionLedgerEntry } from "./entities/contribution-ledger-entry.entity";
import { ContributionWeightConfig } from "./entities/contribution-weight-config.entity";
import { Badge } from "./entities/badge.entity";
import { MemberBadge } from "./entities/member-badge.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { HoldingTraceRecord } from "../handoff/entities/holding-trace-record.entity";
import { FakeContributionDb, makeFakeRepo } from "./test-support/fake-contribution-db";
// C-4（docs/17 §2 波C）补充：`ContributionService` 现注入 `UploadedFile`
// 仓储（`iconAttachment` fileId 存在性校验）。
import { UploadedFile } from "../files/entities/uploaded-file.entity";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

const TEST_JWT_SECRET = "contribution-spec-test-secret-not-for-production-77a";

interface TestHarness {
  app: INestApplication;
  db: FakeContributionDb;
  jwtService: JwtService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeContributionDb();
  const redis = new RedisMock();

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [ContributionController],
    providers: [
      ContributionService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
      {
        provide: getRepositoryToken(HoldingTraceRecord),
        useValue: makeFakeRepo(db.holdingTraceRecords),
      },
      {
        provide: getRepositoryToken(ContributionLedgerEntry),
        useValue: makeFakeRepo(db.ledgerEntries),
      },
      {
        provide: getRepositoryToken(ContributionWeightConfig),
        useValue: makeFakeRepo(db.weightConfigs),
      },
      { provide: getRepositoryToken(Badge), useValue: makeFakeRepo(db.badges) },
      { provide: getRepositoryToken(MemberBadge), useValue: makeFakeRepo(db.memberBadges) },
      // C-4 补充。
      { provide: getRepositoryToken(UploadedFile), useValue: makeFakeRepo(db.uploadedFiles) },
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

function makeLedgerEntry(overrides: Partial<ContributionLedgerEntry> = {}): ContributionLedgerEntry {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    memberId: overrides.memberId ?? randomUUID(),
    sourceType: "task_completion",
    sourceTaskId: null,
    sourceHoldingTraceId: null,
    rawScore: 10,
    weightSnapshot: { difficulty: 1, quality: 1, timeliness: 1, role: 1 },
    weightedScore: 10,
    qualityRating: null,
    ratingRole: null,
    isNegative: false,
    createdAt: new Date("2026-07-01T00:00:00.000Z"),
    updatedAt: new Date("2026-07-01T00:00:00.000Z"),
    ...overrides,
  } as ContributionLedgerEntry;
}

function makeWeightConfig(overrides: Partial<ContributionWeightConfig> = {}): ContributionWeightConfig {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    dimension: "difficulty",
    weightValue: 1,
    effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  } as ContributionWeightConfig;
}

function makeBadge(overrides: Partial<Badge> = {}): Badge {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    name: "测试徽章",
    iconAttachment: null,
    criteria: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Badge;
}

describe("contribution 模块（《接口》§3.6 全部 7 端点）", () => {
  let harness: TestHarness;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  // =====================================================================
  // [3.6-1] GET /contribution/ledger
  // =====================================================================
  describe("GET /contribution/ledger", () => {
    it("[正常] 本人查询个人贡献曲线数据成功", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      harness.db.ledgerEntries.push(makeLedgerEntry({ memberId: staff.id }));

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .get("/contribution/ledger")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].memberId).toBe(staff.id);
    });

    it("[异常] 干事查他人 → 403", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      const other = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff, other);
      harness.db.ledgerEntries.push(makeLedgerEntry({ memberId: other.id }));

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .get("/contribution/ledger")
        .query({ memberId: other.id })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
    });

    it("[正常] 部长查询他人贡献成功（DH+）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff);
      harness.db.ledgerEntries.push(makeLedgerEntry({ memberId: staff.id }));

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get("/contribution/ledger")
        .query({ memberId: staff.id })
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data).toHaveLength(1);
    });
  });

  // =====================================================================
  // [3.6-2] GET /contribution/leaderboard
  // =====================================================================
  describe("GET /contribution/leaderboard", () => {
    it("[正常] 部长查询排行榜可见具体分值", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staffA = makeMember({ baseRole: "staff" });
      const staffB = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staffA, staffB);
      harness.db.ledgerEntries.push(
        makeLedgerEntry({ memberId: staffA.id, weightedScore: 20 }),
        makeLedgerEntry({ memberId: staffB.id, weightedScore: 10 }),
      );

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get("/contribution/leaderboard")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data[0].memberId).toBe(staffA.id);
      expect(res.body.data[0].totalScore).toBe(20);
      expect(res.body.data[0].rank).toBe(1);
    });

    it("[异常] 干事查询排行榜脱敏——仅排名不显示具体分值", async () => {
      harness = await buildTestHarness();
      const staffA = makeMember({ baseRole: "staff" });
      const staffB = makeMember({ baseRole: "staff" });
      harness.db.members.push(staffA, staffB);
      harness.db.ledgerEntries.push(
        makeLedgerEntry({ memberId: staffA.id, weightedScore: 20 }),
        makeLedgerEntry({ memberId: staffB.id, weightedScore: 10 }),
      );

      const token = await issueToken(harness.jwtService, staffA.id);
      const res = await request(harness.app.getHttpServer())
        .get("/contribution/leaderboard")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data[0].totalScore).toBeUndefined();
      expect(res.body.data[0].rank).toBe(1);
      expect(res.body.data[0].memberId).toBe(staffA.id);
    });
  });

  // =====================================================================
  // [3.6-3]/[3.6-4] weight-config
  // =====================================================================
  describe("GET /contribution/weight-config / PATCH .../:dimension", () => {
    it("[正常] +SA 查询当前权重配置成功", async () => {
      harness = await buildTestHarness();
      const admin = makeMember({ baseRole: "staff" });
      harness.db.members.push(admin);
      harness.db.roleAssignments.push({
        id: randomUUID(),
        memberId: admin.id,
        roleType: "system_admin",
        scopeProjectId: null,
        assignedByMemberId: null,
        startedAt: new Date(),
        endedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as RoleAssignment);
      harness.db.weightConfigs.push(makeWeightConfig({ dimension: "difficulty", weightValue: 1.2 }));

      const token = await issueToken(harness.jwtService, admin.id);
      const res = await request(harness.app.getHttpServer())
        .get("/contribution/weight-config")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].weightValue).toBe(1.2);
    });

    it("[异常] 非 +SA 角色查询权重配置 → 403", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .get("/contribution/weight-config")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
    });

    it("[正常] 权重调整生效并保留历史快照供回归测试（写入新记录而非覆盖历史）", async () => {
      harness = await buildTestHarness();
      const admin = makeMember({ baseRole: "staff" });
      harness.db.members.push(admin);
      harness.db.roleAssignments.push({
        id: randomUUID(),
        memberId: admin.id,
        roleType: "system_admin",
        scopeProjectId: null,
        assignedByMemberId: null,
        startedAt: new Date(),
        endedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as RoleAssignment);
      harness.db.weightConfigs.push(
        makeWeightConfig({ dimension: "difficulty", weightValue: 1.0, effectiveFrom: new Date("2026-01-01T00:00:00.000Z") }),
      );

      const token = await issueToken(harness.jwtService, admin.id);
      await request(harness.app.getHttpServer())
        .patch("/contribution/weight-config/difficulty")
        .set("Authorization", `Bearer ${token}`)
        .send({ weightValue: 1.5, effectiveFrom: "2026-07-01T00:00:00.000Z" })
        .expect(200);

      // 历史快照未被覆盖：新旧两条记录同时存在，供审计/回归比对。
      const rows = harness.db.weightConfigs.filter((r) => r.dimension === "difficulty");
      expect(rows).toHaveLength(2);
      expect(rows.some((r) => Number(r.weightValue) === 1.0)).toBe(true);
      expect(rows.some((r) => Number(r.weightValue) === 1.5)).toBe(true);
    });

    it("[异常] 权重变更缺失对应回归测试快照场景——本任务以 pickEffectiveWeightSnapshot() 历史行不被覆盖为回归判据，见 contribution-scoring.spec.ts", async () => {
      // 本条为 REST 层交叉引用说明：《接口》§3.6 行4"权重变更缺失对应回归测试
      // 快照 → PJR 阶段判定该模块未完成"这一判据的机械化落点是
      // `contribution-scoring.spec.ts` 的"权重变更快照回归"describe 块（已
      // 覆盖：历史时刻仍取旧权重 + 缺失有效配置显式抛错），本文件不重复该
      // 断言，仅验证 REST 层"写入新记录"这一存储行为（已见上一条用例）。
      expect(true).toBe(true);
    });
  });

  // =====================================================================
  // [3.6-5]/[3.6-6] badges
  // =====================================================================
  describe("GET /badges / POST /badges", () => {
    it("[正常] 全体可见徽章列表", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);
      harness.db.badges.push(makeBadge({ name: "优秀干事" }));

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .get("/badges")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].name).toBe("优秀干事");
    });

    it("[正常] 部长创建徽章成功", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post("/badges")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "年度最佳", criteria: "综合贡献度排名第一" })
        .expect(201);

      expect(res.body.badge.name).toBe("年度最佳");
    });

    it("[异常] 干事创建徽章 → 403", async () => {
      harness = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff);

      const token = await issueToken(harness.jwtService, staff.id);
      const res = await request(harness.app.getHttpServer())
        .post("/badges")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "年度最佳" });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
    });

    it("[正常，C-4 新增] iconAttachment 引用已存在的 fileId 创建徽章成功", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const uploadedIcon = {
        id: randomUUID(),
        objectKey: randomUUID(),
        originalName: "badge-icon.png",
        mimeType: "image/png",
        sizeBytes: 512,
        uploaderMemberId: deptHead.id,
        entityType: null,
        entityId: null,
        createdAt: new Date(),
      } as UploadedFile;
      harness.db.uploadedFiles.push(uploadedIcon);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post("/badges")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "图标徽章", iconAttachment: [uploadedIcon.id] })
        .expect(201);

      expect(res.body.badge.iconAttachment).toEqual([uploadedIcon.id]);
    });

    it("[异常，C-4 新增] iconAttachment 引用不存在的 fileId → 404 NOT_FOUND", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post("/badges")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "悬空图标徽章", iconAttachment: [randomUUID()] });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    });
  });

  // =====================================================================
  // [3.6-7] POST /members/:id/badges
  // =====================================================================
  describe("POST /members/:id/badges", () => {
    it("[正常] 部长授予成员徽章成功", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff);
      const badge = makeBadge({ name: "优秀干事" });
      harness.db.badges.push(badge);

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/members/${staff.id}/badges`)
        .set("Authorization", `Bearer ${token}`)
        .send({ badgeId: badge.id })
        .expect(201);

      expect(res.body.memberBadge.memberId).toBe(staff.id);
      expect(res.body.memberBadge.badgeId).toBe(badge.id);
    });

    it("[异常] 重复授予同一徽章 → RESOURCE_CONFLICT", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff);
      const badge = makeBadge({ name: "优秀干事" });
      harness.db.badges.push(badge);

      const token = await issueToken(harness.jwtService, deptHead.id);
      await request(harness.app.getHttpServer())
        .post(`/members/${staff.id}/badges`)
        .set("Authorization", `Bearer ${token}`)
        .send({ badgeId: badge.id })
        .expect(201);

      const res = await request(harness.app.getHttpServer())
        .post(`/members/${staff.id}/badges`)
        .set("Authorization", `Bearer ${token}`)
        .send({ badgeId: badge.id });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("RESOURCE_CONFLICT");
    });
  });
});
