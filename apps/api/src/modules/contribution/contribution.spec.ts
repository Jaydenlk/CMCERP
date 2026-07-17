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
  // [3.6-2] GET /contribution/leaderboard —— G3/G6 三档可见性（用户拍板，
  // 逐字执行：①部长无 KPI 不计分不上榜不参与排名 ②干事只见自己一行含真实
  // 分数 ③DH+ 见全部干事行真实分数）+ 行内 memberName（G6）。
  // 本 describe 块取代旧"干事查询排行榜脱敏（仅排名不显分值）"口径——该口径
  // 已被 2026-07-11 用户拍板的三档规则取代，不再是本模块目标行为。
  // =====================================================================
  describe("GET /contribution/leaderboard（三档可见性）", () => {
    it("[正常] DH+ 查询排行榜可见全部干事真实分数 + memberName", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staffA = makeMember({ baseRole: "staff", name: "张三" });
      const staffB = makeMember({ baseRole: "staff", name: "李四" });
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

      expect(res.body.data).toHaveLength(2);
      expect(res.body.data[0].memberId).toBe(staffA.id);
      expect(res.body.data[0].memberName).toBe("张三");
      expect(res.body.data[0].totalScore).toBe(20);
      expect(res.body.data[0].rank).toBe(1);
      expect(res.body.data[1].memberId).toBe(staffB.id);
      expect(res.body.data[1].memberName).toBe("李四");
      expect(res.body.data[1].totalScore).toBe(10);
    });

    it("[正常] +SA（非 DH+ 基础角色但叠加系统管理员）查询排行榜可见全部干事真实分数——SA 按部长同档处理（《总纲》断点区 2026-07-12 拍板：SA 按部长+同等或全见），不计分不上榜不参与排名，但可见其余全部干事真实分数", async () => {
      harness = await buildTestHarness();
      const admin = makeMember({ baseRole: "staff" });
      const staffA = makeMember({ baseRole: "staff", name: "张三" });
      const staffB = makeMember({ baseRole: "staff", name: "李四" });
      harness.db.members.push(admin, staffA, staffB);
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
      harness.db.ledgerEntries.push(
        makeLedgerEntry({ memberId: staffA.id, weightedScore: 20 }),
        makeLedgerEntry({ memberId: staffB.id, weightedScore: 10 }),
        // 数据异常场景防御性验证（同 G3①部长自身不上榜用例的取舍）：即使
        // SA 自己名下存在流水记录，查询层也必须把 SA 从行集合里剔除。
        makeLedgerEntry({ memberId: admin.id, weightedScore: 999 }),
      );

      const token = await issueToken(harness.jwtService, admin.id);
      const res = await request(harness.app.getHttpServer())
        .get("/contribution/leaderboard")
        .set("Authorization", `Bearer ${token}`);

      // +SA 现已被 isDHPlus() 判据集合覆盖（DH|IC|+SA，见
      // contribution.service.ts isDHPlus() 定义），SA 与 DH+ 同档：可见
      // 全部干事真实分数，且 SA 自己（即使有历史流水）不计分/不上榜/不
      // 参与排名，故行集合只含 staffA/staffB 两个真实 ST 成员，不含 admin
      // 自己。
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(2);
      const ids = res.body.data.map((row: { memberId: string }) => row.memberId);
      expect(ids).not.toContain(admin.id);
      expect(ids).toContain(staffA.id);
      expect(ids).toContain(staffB.id);
      expect(res.body.data[0].memberId).toBe(staffA.id);
      expect(res.body.data[0].memberName).toBe("张三");
      expect(res.body.data[0].totalScore).toBe(20);
      expect(res.body.data[1].memberId).toBe(staffB.id);
      expect(res.body.data[1].memberName).toBe("李四");
      expect(res.body.data[1].totalScore).toBe(10);
    });

    it("[正常] 干事只见自己一行——真实分数 + 在全 ST 排行中的真实名次", async () => {
      harness = await buildTestHarness();
      const staffA = makeMember({ baseRole: "staff", name: "张三" });
      const staffB = makeMember({ baseRole: "staff", name: "李四" });
      const staffC = makeMember({ baseRole: "staff", name: "王五" });
      harness.db.members.push(staffA, staffB, staffC);
      harness.db.ledgerEntries.push(
        makeLedgerEntry({ memberId: staffA.id, weightedScore: 20 }),
        makeLedgerEntry({ memberId: staffB.id, weightedScore: 30 }),
        makeLedgerEntry({ memberId: staffC.id, weightedScore: 10 }),
      );

      const token = await issueToken(harness.jwtService, staffA.id);
      const res = await request(harness.app.getHttpServer())
        .get("/contribution/leaderboard")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      // 对照组：只返回自己一行（防"全员 403 假绿"——响应是 200 且确实只有
      // 一行属于调用者本人，不是被拦截导致的空数组）。
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].memberId).toBe(staffA.id);
      expect(res.body.data[0].memberName).toBe("张三");
      // staffB(30) > staffA(20) > staffC(10)：staffA 真实名次为 2，非脱敏
      // 占位值——验证"在全 ST 排行中的名次"而非"只有自己时的名次 1"。
      expect(res.body.data[0].rank).toBe(2);
      expect(res.body.data[0].totalScore).toBe(20);
    });

    it("[越权] 干事看不到他人的行（行集合不含其他成员，非仅字段脱敏）", async () => {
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

      const otherIds = res.body.data.map((row: { memberId: string }) => row.memberId).filter((id: string) => id !== staffA.id);
      expect(otherIds).toHaveLength(0);
      expect(JSON.stringify(res.body)).not.toContain(staffB.id);
    });

    it("[G3①] 部长（DH）自己有历史流水也不出现在排行榜行集合里——部长无 KPI 不上榜不参与排名", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staffA = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staffA);
      harness.db.ledgerEntries.push(
        // 数据异常场景防御性验证：即使部长名下存在流水记录（不应发生，但
        // 查询层必须兜底过滤，不能假设写入侧一定干净）。
        makeLedgerEntry({ memberId: deptHead.id, weightedScore: 999 }),
        makeLedgerEntry({ memberId: staffA.id, weightedScore: 20 }),
      );

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get("/contribution/leaderboard")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      const ids = res.body.data.map((row: { memberId: string }) => row.memberId);
      expect(ids).not.toContain(deptHead.id);
      expect(ids).toContain(staffA.id);
      expect(res.body.data).toHaveLength(1);
    });

    it("[G3①] 指导老师（IC，isDHPlus 判据集合内）不出现在行集合里", async () => {
      harness = await buildTestHarness();
      const instructor = makeMember({ baseRole: "instructor" });
      const staffA = makeMember({ baseRole: "staff" });
      harness.db.members.push(instructor, staffA);
      harness.db.ledgerEntries.push(makeLedgerEntry({ memberId: staffA.id, weightedScore: 20 }));

      const token = await issueToken(harness.jwtService, instructor.id);
      const res = await request(harness.app.getHttpServer())
        .get("/contribution/leaderboard")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      const ids = res.body.data.map((row: { memberId: string }) => row.memberId);
      expect(ids).not.toContain(instructor.id);
    });

    it("[边界] 干事零流水（新人）仍出现在排行榜自己一行，分数 0", async () => {
      harness = await buildTestHarness();
      const staffA = makeMember({ baseRole: "staff", name: "新人甲" });
      const staffB = makeMember({ baseRole: "staff" });
      harness.db.members.push(staffA, staffB);
      harness.db.ledgerEntries.push(makeLedgerEntry({ memberId: staffB.id, weightedScore: 10 }));

      const token = await issueToken(harness.jwtService, staffA.id);
      const res = await request(harness.app.getHttpServer())
        .get("/contribution/leaderboard")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].memberId).toBe(staffA.id);
      expect(res.body.data[0].totalScore).toBe(0);
      expect(res.body.data[0].memberName).toBe("新人甲");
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

    it("[G2] seed 落库后四维度权重齐全——getEffectiveWeightSnapshot() 不再抛错（上线即炸场景已修复）", async () => {
      harness = await buildTestHarness();
      // 模拟迁移 seed 落库后的运行时状态：四维度权重齐全（对应
      // `1783230000000-seed-contribution-weights.ts` up() 的产出，真实迁移
      // 落库验证见 `verify-migration.mjs --reverts 1` 输出 + 交付报告"迁移
      // 真验"一节，本用例验证的是"权重齐全时 service 侧不抛错"这一行为，
      // 不重复迁移 SQL 本身的真库验证）。
      harness.db.weightConfigs.push(
        makeWeightConfig({ dimension: "difficulty", weightValue: 1, effectiveFrom: new Date("1970-01-01T00:00:00.000Z") }),
        makeWeightConfig({ dimension: "quality", weightValue: 1, effectiveFrom: new Date("1970-01-01T00:00:00.000Z") }),
        makeWeightConfig({ dimension: "timeliness", weightValue: 1, effectiveFrom: new Date("1970-01-01T00:00:00.000Z") }),
        makeWeightConfig({ dimension: "role", weightValue: 1, effectiveFrom: new Date("1970-01-01T00:00:00.000Z") }),
      );

      const service = harness.app.get(ContributionService);
      await expect(service.getEffectiveWeightSnapshot(new Date("2026-07-11T00:00:00.000Z"))).resolves.toEqual({
        difficulty: 1,
        quality: 1,
        timeliness: 1,
        role: 1,
      });
    });

    it("[对照，无 seed] 缺维度权重配置时 getEffectiveWeightSnapshot() 仍应显式抛错（防止本任务把该判据误改成静默兜底）", async () => {
      harness = await buildTestHarness();
      // 有意只放 3 个维度，缺 `role`——验证"缺维度报错"这一既有红线本身未被
      // 本卡的 seed 修复破坏（seed 只是解决"缺 seed 数据"，不改变"配置不全
      // 就该报错"这条既有判据，`pickEffectiveWeightSnapshot()` 本体行为不变，
      // 见 `contribution-scoring.spec.ts` 同名判据）。
      harness.db.weightConfigs.push(
        makeWeightConfig({ dimension: "difficulty", weightValue: 1, effectiveFrom: new Date("1970-01-01T00:00:00.000Z") }),
        makeWeightConfig({ dimension: "quality", weightValue: 1, effectiveFrom: new Date("1970-01-01T00:00:00.000Z") }),
        makeWeightConfig({ dimension: "timeliness", weightValue: 1, effectiveFrom: new Date("1970-01-01T00:00:00.000Z") }),
      );

      const service = harness.app.get(ContributionService);
      await expect(
        service.getEffectiveWeightSnapshot(new Date("2026-07-11T00:00:00.000Z")),
      ).rejects.toThrow();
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

  // =====================================================================
  // G7 新增：GET /badges/members（徽章获得者聚合，badge→获得成员列表）。
  // 可见性 P-6 未拍板，保守默认：ST 只见自己获得的徽章 / DH+ 见全部
  // （本任务范围内最小设计，交付报告披露；接口 shape：
  // `{ data: [{ badgeId, badgeName, members: [{ memberId, memberName,
  // awardedAt }] }] }`）。
  // =====================================================================
  describe("GET /badges/members（G7 徽章获得者聚合，两档可见性）", () => {
    it("[正常] DH+ 查询可见全部成员的徽章获得记录", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      const staffA = makeMember({ baseRole: "staff", name: "张三" });
      const staffB = makeMember({ baseRole: "staff", name: "李四" });
      harness.db.members.push(deptHead, staffA, staffB);
      const badge = makeBadge({ name: "优秀干事" });
      harness.db.badges.push(badge);
      harness.db.memberBadges.push(
        { id: randomUUID(), memberId: staffA.id, badgeId: badge.id, awardedAt: new Date("2026-07-01T00:00:00.000Z"), createdAt: new Date(), updatedAt: new Date() } as MemberBadge,
        { id: randomUUID(), memberId: staffB.id, badgeId: badge.id, awardedAt: new Date("2026-07-02T00:00:00.000Z"), createdAt: new Date(), updatedAt: new Date() } as MemberBadge,
      );

      const token = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get("/badges/members")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].badgeId).toBe(badge.id);
      expect(res.body.data[0].badgeName).toBe("优秀干事");
      const memberIds = res.body.data[0].members.map((m: { memberId: string }) => m.memberId);
      expect(memberIds).toContain(staffA.id);
      expect(memberIds).toContain(staffB.id);
      const namesByMemberId = new Map(
        res.body.data[0].members.map((m: { memberId: string; memberName: string }) => [m.memberId, m.memberName]),
      );
      expect(namesByMemberId.get(staffA.id)).toBe("张三");
      expect(namesByMemberId.get(staffB.id)).toBe("李四");
    });

    it("[对照组] 干事查询只见自己获得的徽章——防'全员皆空数组'假绿：调用者确实持有该徽章时能看到自己那条", async () => {
      harness = await buildTestHarness();
      const staffA = makeMember({ baseRole: "staff", name: "张三" });
      const staffB = makeMember({ baseRole: "staff", name: "李四" });
      harness.db.members.push(staffA, staffB);
      const badge = makeBadge({ name: "优秀干事" });
      harness.db.badges.push(badge);
      harness.db.memberBadges.push(
        { id: randomUUID(), memberId: staffA.id, badgeId: badge.id, awardedAt: new Date("2026-07-01T00:00:00.000Z"), createdAt: new Date(), updatedAt: new Date() } as MemberBadge,
      );

      const token = await issueToken(harness.jwtService, staffA.id);
      const res = await request(harness.app.getHttpServer())
        .get("/badges/members")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].members).toHaveLength(1);
      expect(res.body.data[0].members[0].memberId).toBe(staffA.id);
    });

    it("[越权] 干事看不到他人获得的徽章记录（行集合不含他人，非全员 403）", async () => {
      harness = await buildTestHarness();
      const staffA = makeMember({ baseRole: "staff" });
      const staffB = makeMember({ baseRole: "staff" });
      harness.db.members.push(staffA, staffB);
      const badge = makeBadge({ name: "优秀干事" });
      harness.db.badges.push(badge);
      harness.db.memberBadges.push(
        { id: randomUUID(), memberId: staffB.id, badgeId: badge.id, awardedAt: new Date("2026-07-02T00:00:00.000Z"), createdAt: new Date(), updatedAt: new Date() } as MemberBadge,
      );

      const token = await issueToken(harness.jwtService, staffA.id);
      const res = await request(harness.app.getHttpServer())
        .get("/badges/members")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      // 调用者未获得任何徽章，且他人（staffB）的获得记录不得出现——聚合结果
      // 应为空（不是因为 403 拦截，而是因为过滤后确实无属于自己的行）。
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain(staffB.id);
      expect(res.body.data).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------
  // C-INPUT（docs/17 波C 表格）：`POST /members/:id/badges` 的 `:id`
  // （awardBadge 里映射为 memberId）此前零校验，非 UUID 字符串会被
  // `contribution.service.ts` 内部查询原样拼进 SQL 触发 Postgres 22P02 500。
  // -------------------------------------------------------------------
  describe("C-INPUT：POST /members/:id/badges 非 UUID → 400", () => {
    it("[异常] 非 UUID 的 :id（memberId） → 400 VALIDATION_FAILED（不是 500）", async () => {
      harness = await buildTestHarness();
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/members/not-a-uuid/badges")
        .set("Authorization", `Bearer ${token}`)
        .send({ badgeId: randomUUID() });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });
});
