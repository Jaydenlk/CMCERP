// `announcement.spec.ts` — docs/17 §4 ANN-1《测试清单》全部条目（≥24 条）：
// 创建/边界/XSS拒绝/受众四合法四非法/PATCH新revision旧不变/published隔离/
// 首发SILENT拒/correction两模式/无修改重复发布拒/ACTIVE冻结/非ACTIVE排除/
// 部门/角色/recipient唯一/archive终态/version冲突/四身份权限/401非404。
//
// Mutation 自证×3（卡文《Mutation 自证》逐字，见对应测试用例注释
// "[MUTATION-n]"）：
//   1. 掏权限判断（`assertChairOrInstructor`）→ 部长创建测试红
//   2. 删 ACTIVE 过滤（`resolveAudienceMemberIds` 的 `status: 'active'`）→
//      离队排除测试红
//   3. PATCH 直改 publishedRevision → 已发布编辑隔离测试红
// 三处均在服务实现文件里，本文件对应测试见下方标注；mutation 复跑过程记录
// 在交付报告 `FIX-ANN1.md`。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { AnnouncementController } from "./announcement.controller";
import { AnnouncementService } from "./announcement.service";
import { Announcement } from "./entities/announcement.entity";
import { AnnouncementRevision } from "./entities/announcement-revision.entity";
import { AnnouncementPublication } from "./entities/announcement-publication.entity";
import { AnnouncementRecipient } from "./entities/announcement-recipient.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { FakeAnnouncementDb, makeFakeRepo } from "./test-support/fake-announcement-db";
import {
  ANNOUNCEMENT_DELIVERY_STATS_SERVICE,
  type AnnouncementDeliveryStats,
  type AnnouncementDeliveryStatsService,
} from "./announcement-delivery-stats.contract";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

const TEST_JWT_SECRET = "announcement-spec-test-secret-not-for-production-33c";

interface TestHarness {
  app: INestApplication;
  db: FakeAnnouncementDb;
  jwtService: JwtService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeAnnouncementDb();
  const redis = new RedisMock();

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [AnnouncementController],
    providers: [
      AnnouncementService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db, db.members) },
      {
        provide: getRepositoryToken(RoleAssignment),
        useValue: makeFakeRepo(db, db.roleAssignments),
      },
      { provide: getRepositoryToken(Announcement), useValue: makeFakeRepo(db, db.announcements) },
      {
        provide: getRepositoryToken(AnnouncementRevision),
        useValue: makeFakeRepo(db, db.announcementRevisions),
      },
      {
        provide: getRepositoryToken(AnnouncementPublication),
        useValue: makeFakeRepo(db, db.announcementPublications),
      },
      {
        provide: getRepositoryToken(AnnouncementRecipient),
        useValue: makeFakeRepo(db, db.announcementRecipients),
      },
      // D16 依赖：本文件（ANN-1 既有 6 端点测试）不测统计端点，此处只需让
      // `AnnouncementService` 的 DI 能解析出来（构造函数新增的必需依赖），
      // 具体统计行为的权限/IDOR/口径测试见同目录
      // `announcement-delivery-stats.spec.ts`。
      {
        provide: ANNOUNCEMENT_DELIVERY_STATS_SERVICE,
        useValue: {
          async getPublicationDeliveryStats(): Promise<AnnouncementDeliveryStats> {
            throw new Error("本文件（ANN-1 既有端点测试）不应调用 D16 统计服务");
          },
        } satisfies AnnouncementDeliveryStatsService,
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
    phone: `139${id.replace(/-/g, "").slice(0, 8)}`,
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

const VALID_BODY = {
  title: "测试公告标题",
  bodyMarkdown: "这是一条测试公告正文。",
  audienceKind: "ALL_MEMBERS" as const,
};

describe("announcement 模块（docs/17 §4 ANN-1 全部 6 端点）", () => {
  let harness: TestHarness;
  let chair: Member;
  let instructor: Member;
  let departmentHead: Member;
  let staff: Member;
  let sysAdminOnlyStaff: Member;

  beforeEach(async () => {
    harness = await buildTestHarness();
    chair = makeMember({ baseRole: "chair" });
    instructor = makeMember({ baseRole: "instructor" });
    departmentHead = makeMember({ baseRole: "department_head" });
    staff = makeMember({ baseRole: "staff" });
    sysAdminOnlyStaff = makeMember({ baseRole: "staff" });
    harness.db.members.push(chair, instructor, departmentHead, staff, sysAdminOnlyStaff);
    harness.db.roleAssignments.push({
      id: randomUUID(),
      memberId: sysAdminOnlyStaff.id,
      roleType: "system_admin",
      scopeProjectId: null,
      assignedByMemberId: null,
      startedAt: new Date(),
      endedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as RoleAssignment);
  });

  afterEach(async () => {
    await harness.app.close();
  });

  async function tokenFor(member: Member): Promise<string> {
    return issueToken(harness.jwtService, member.id);
  }

  // -----------------------------------------------------------------
  // POST /announcements
  // -----------------------------------------------------------------
  describe("POST /announcements", () => {
    it("[正常/创建] 主席创建公告 → 201 DRAFT rev1", async () => {
      const token = await tokenFor(chair);
      const res = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send(VALID_BODY)
        .expect(201);

      expect(res.body.announcement.status).toBe("DRAFT");
      expect(res.body.announcement.currentRevisionNumber).toBe(1);
      expect(res.body.announcement.version).toBe(1);
      expect(res.body.revision.revisionNumber).toBe(1);
      expect(res.body.revision.title).toBe(VALID_BODY.title);
    });

    it("[边界] title 恰好 120 字符 → 201；121 字符 → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const title120 = "标".repeat(120);
      const okRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, title: title120 })
        .expect(201);
      expect(okRes.body.revision.title).toHaveLength(120);

      const title121 = "标".repeat(121);
      const failRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, title: title121 })
        .expect(400);
      expect(failRes.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[边界] bodyMarkdown 恰好 5000 字符 → 201；5001 字符 → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const body5000 = "正".repeat(5000);
      await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, bodyMarkdown: body5000 })
        .expect(201);

      const body5001 = "正".repeat(5001);
      const failRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, bodyMarkdown: body5001 })
        .expect(400);
      expect(failRes.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[XSS拒绝] bodyMarkdown 含原始 HTML 标签 → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const res = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, bodyMarkdown: "正文<script>alert(1)</script>结尾" })
        .expect(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[XSS拒绝] bodyMarkdown 含 javascript: URL → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const res = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, bodyMarkdown: "点击 javascript:alert(1) 查看" })
        .expect(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[受众合法×4] PUBLIC/ALL_MEMBERS 空 values；DEPARTMENTS ['photo']；ROLES ['staff'] 均 201", async () => {
      const token = await tokenFor(chair);
      const cases: Array<{ audienceKind: string; audienceValues?: string[] }> = [
        { audienceKind: "PUBLIC" },
        { audienceKind: "ALL_MEMBERS" },
        { audienceKind: "DEPARTMENTS", audienceValues: ["photo"] },
        { audienceKind: "ROLES", audienceValues: ["staff"] },
      ];
      for (const c of cases) {
        const res = await request(harness.app.getHttpServer() as never)
          .post("/announcements")
          .set("Authorization", `Bearer ${token}`)
          .send({ ...VALID_BODY, ...c })
          .expect(201);
        expect(res.body.revision.audienceKind).toBe(c.audienceKind);
      }
    });

    it("[受众非法×4] PUBLIC带values/DEPARTMENTS空/DEPARTMENTS非法值/ROLES非法值 均 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const cases: Array<{ audienceKind: string; audienceValues?: string[] }> = [
        { audienceKind: "PUBLIC", audienceValues: ["photo"] },
        { audienceKind: "DEPARTMENTS", audienceValues: [] },
        { audienceKind: "DEPARTMENTS", audienceValues: ["joint"] },
        { audienceKind: "ROLES", audienceValues: ["not_a_role"] },
      ];
      for (const c of cases) {
        const res = await request(harness.app.getHttpServer() as never)
          .post("/announcements")
          .set("Authorization", `Bearer ${token}`)
          .send({ ...VALID_BODY, ...c })
          .expect(400);
        expect(res.body.error.code).toBe("VALIDATION_FAILED");
      }
    });

    it("[event时间约束] eventEndAt 早于 eventStartAt → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const res = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({
          ...VALID_BODY,
          eventStartAt: "2026-08-01T10:00:00.000Z",
          eventEndAt: "2026-08-01T09:00:00.000Z",
        })
        .expect(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[四身份权限] 主席/指导老师 201；部长/干事/纯SA 403 FORBIDDEN_ROLE", async () => {
      const chairRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${await tokenFor(chair)}`)
        .send(VALID_BODY);
      expect(chairRes.status).toBe(201);

      const instructorRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${await tokenFor(instructor)}`)
        .send(VALID_BODY);
      expect(instructorRes.status).toBe(201);

      // [MUTATION-1 锚点] 掏空 `assertChairOrInstructor` 判断 → 本条会从
      // 403 变成 201，测试变红，证明权限门确实在守卫。
      const dhRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${await tokenFor(departmentHead)}`)
        .send(VALID_BODY);
      expect(dhRes.status).toBe(403);
      expect(dhRes.body.error.code).toBe("FORBIDDEN_ROLE");

      const staffRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${await tokenFor(staff)}`)
        .send(VALID_BODY);
      expect(staffRes.status).toBe(403);
      expect(staffRes.body.error.code).toBe("FORBIDDEN_ROLE");

      const saOnlyRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${await tokenFor(sysAdminOnlyStaff)}`)
        .send(VALID_BODY);
      expect(saOnlyRes.status).toBe(403);
      expect(saOnlyRes.body.error.code).toBe("FORBIDDEN_ROLE");
    });

    it("[401非404] 未登录（无 token）→ 401 UNAUTHENTICATED，不是 404", async () => {
      const res = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .send(VALID_BODY);
      expect(res.status).toBe(401);
      expect(res.status).not.toBe(404);
    });

    it("[401非404×5] 其余 5 个端点未登录同样 401 非 404（同一 JwtAuthGuard 链）", async () => {
      const anyId = randomUUID();
      const listRes = await request(harness.app.getHttpServer() as never).get("/announcements");
      expect(listRes.status).toBe(401);

      const getRes = await request(harness.app.getHttpServer() as never).get(
        `/announcements/${anyId}`,
      );
      expect(getRes.status).toBe(401);

      const patchRes = await request(harness.app.getHttpServer() as never)
        .patch(`/announcements/${anyId}`)
        .send({ ...VALID_BODY, expectedVersion: 1 });
      expect(patchRes.status).toBe(401);

      const pubRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${anyId}/publications`)
        .send({ deliveryMode: "BROADCAST" });
      expect(pubRes.status).toBe(401);

      const archiveRes = await request(harness.app.getHttpServer() as never).post(
        `/announcements/${anyId}/archive`,
      );
      expect(archiveRes.status).toBe(401);
    });
  });

  // -----------------------------------------------------------------
  // GET /announcements、GET /announcements/:id
  // -----------------------------------------------------------------
  describe("GET /announcements 与 GET /announcements/:id", () => {
    it("[正常] 分页列表返回 meta.page/pageSize/total", async () => {
      const token = await tokenFor(chair);
      for (let i = 0; i < 3; i += 1) {
        await request(harness.app.getHttpServer() as never)
          .post("/announcements")
          .set("Authorization", `Bearer ${token}`)
          .send(VALID_BODY);
      }
      const res = await request(harness.app.getHttpServer() as never)
        .get("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      expect(res.body.data.length).toBe(3);
      expect(res.body.meta.total).toBe(3);
      expect(res.body.meta.page).toBe(1);
    });

    it("[404] 不存在的 id → 404 NOT_FOUND", async () => {
      const token = await tokenFor(chair);
      const res = await request(harness.app.getHttpServer() as never)
        .get(`/announcements/${randomUUID()}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    });

    // CONTENT-FE-1 遗留缺口①：列表 DTO 此前不含 title（活在独立的
    // `AnnouncementRevision` 表上），前端得逐条兜 `GET /:id` 详情才能拿到标题。
    it("[CFE1-①] 列表响应每条记录含当前版本 title；PATCH 后列表 title 跟着换成新版本（不是固定拿 rev1）", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, title: "初始标题" });
      const id = createRes.body.announcement.id as string;

      const listResBeforePatch = await request(harness.app.getHttpServer() as never)
        .get("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      const rowBefore = listResBeforePatch.body.data.find(
        (a: { id: string }) => a.id === id,
      );
      expect(rowBefore.title).toBe("初始标题");

      await request(harness.app.getHttpServer() as never)
        .patch(`/announcements/${id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, title: "修改后标题", expectedVersion: 1 })
        .expect(200);

      const listResAfterPatch = await request(harness.app.getHttpServer() as never)
        .get("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      const rowAfter = listResAfterPatch.body.data.find(
        (a: { id: string }) => a.id === id,
      );
      // [MUTATION 锚点] 若 `listAnnouncements()` 的 join 被改成固定匹配
      // `revisionNumber === 1` 而非 `announcement.currentRevisionNumber`，本
      // 断言（列表标题应跟着 PATCH 换成最新版）会变红——列表会一直显示旧标题。
      expect(rowAfter.title).toBe("修改后标题");
      expect(rowAfter.title).not.toBe("初始标题");
    });
  });

  // -----------------------------------------------------------------
  // PATCH /announcements/:id
  // -----------------------------------------------------------------
  describe("PATCH /announcements/:id", () => {
    it("[正常] PATCH 生成新 revision，旧 revision 不变（不可变性）", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send(VALID_BODY);
      const id = createRes.body.announcement.id as string;

      const patchRes = await request(harness.app.getHttpServer() as never)
        .patch(`/announcements/${id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, title: "修改后的标题", expectedVersion: 1 })
        .expect(200);

      expect(patchRes.body.announcement.currentRevisionNumber).toBe(2);
      expect(patchRes.body.announcement.version).toBe(2);
      expect(patchRes.body.revision.revisionNumber).toBe(2);
      expect(patchRes.body.revision.title).toBe("修改后的标题");

      // 旧 revision（rev1）必须原样保留，未被覆盖。
      const oldRevision = harness.db.announcementRevisions.find(
        (r) => r.announcementId === id && r.revisionNumber === 1,
      );
      expect(oldRevision).toBeDefined();
      expect(oldRevision!.title).toBe(VALID_BODY.title);
    });

    it("[version冲突] expectedVersion 与当前不一致 → 409 ANNOUNCEMENT_VERSION_CONFLICT", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send(VALID_BODY);
      const id = createRes.body.announcement.id as string;

      const res = await request(harness.app.getHttpServer() as never)
        .patch(`/announcements/${id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, title: "尝试用旧版本号", expectedVersion: 999 })
        .expect(409);
      expect(res.body.error.code).toBe("ANNOUNCEMENT_VERSION_CONFLICT");
    });

    it("[published隔离] 发布后 PATCH：不得直改 published revision，须新建 revision 且 publishedRevisionNumber 不变", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send(VALID_BODY);
      const id = createRes.body.announcement.id as string;

      await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "BROADCAST" })
        .expect(201);

      const publishedRevisionRowBefore = { ...harness.db.announcementRevisions.find(
        (r) => r.announcementId === id && r.revisionNumber === 1,
      )! };

      const patchRes = await request(harness.app.getHttpServer() as never)
        .patch(`/announcements/${id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, title: "发布后的修改", expectedVersion: 1 })
        .expect(200);

      // [MUTATION-3 锚点] 若服务层被改为"直接修改 published revision 的
      // title"而非新建 rev2，本断言（旧行 title 仍是原文案）会变红。
      const publishedRevisionRowAfter = harness.db.announcementRevisions.find(
        (r) => r.announcementId === id && r.revisionNumber === 1,
      );
      expect(publishedRevisionRowAfter!.title).toBe(publishedRevisionRowBefore.title);
      expect(publishedRevisionRowAfter!.title).not.toBe("发布后的修改");

      expect(patchRes.body.revision.revisionNumber).toBe(2);
      expect(patchRes.body.announcement.publishedRevisionNumber).toBe(1);
      expect(patchRes.body.announcement.currentRevisionNumber).toBe(2);
    });

    it("[ARCHIVED态] 已归档公告 PATCH → 409 ANNOUNCEMENT_ARCHIVED", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send(VALID_BODY);
      const id = createRes.body.announcement.id as string;

      await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/archive`)
        .set("Authorization", `Bearer ${token}`)
        .expect(201);

      const res = await request(harness.app.getHttpServer() as never)
        .patch(`/announcements/${id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, expectedVersion: 1 })
        .expect(409);
      expect(res.body.error.code).toBe("ANNOUNCEMENT_ARCHIVED");
    });
  });

  // -----------------------------------------------------------------
  // POST /announcements/:id/publications
  // -----------------------------------------------------------------
  describe("POST /announcements/:id/publications", () => {
    it("[首发SILENT拒] 首次发布用 SILENT → 400 INITIAL_PUBLICATION_MUST_BROADCAST", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send(VALID_BODY);
      const id = createRes.body.announcement.id as string;

      const res = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "SILENT" })
        .expect(400);
      expect(res.body.error.code).toBe("INITIAL_PUBLICATION_MUST_BROADCAST");
    });

    it("[ACTIVE冻结] 首发 BROADCAST：recipientCount=当时 ACTIVE 成员数，写入 Recipient 行数一致", async () => {
      const token = await tokenFor(chair);
      const activeExtra = makeMember({ status: "active" });
      harness.db.members.push(activeExtra);

      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, audienceKind: "ALL_MEMBERS" });
      const id = createRes.body.announcement.id as string;

      const activeCountBefore = harness.db.members.filter((m) => m.status === "active").length;

      const pubRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "BROADCAST" })
        .expect(201);

      expect(pubRes.body.publication.recipientCount).toBe(activeCountBefore);
      const recipientRows = harness.db.announcementRecipients.filter(
        (r) => r.publicationId === pubRes.body.publication.id,
      );
      expect(recipientRows).toHaveLength(activeCountBefore);
      expect(recipientRows.every((r) => r.status === "PENDING")).toBe(true);
    });

    it("[非ACTIVE排除/MUTATION-2锚点] 已离队(departed)成员不计入 BROADCAST 受众", async () => {
      const token = await tokenFor(chair);
      const departedMember = makeMember({ status: "departed" });
      harness.db.members.push(departedMember);

      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, audienceKind: "ALL_MEMBERS" });
      const id = createRes.body.announcement.id as string;

      const pubRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "BROADCAST" })
        .expect(201);

      // [MUTATION-2 锚点] 若服务层 `resolveAudienceMemberIds()` 被改为不带
      // `status: 'active'` 过滤（即全体 members 不分状态），本断言（离队者
      // 不在受众名单里）会变红——离队成员会被错误地纳入受众。
      const recipientMemberIds = harness.db.announcementRecipients
        .filter((r) => r.publicationId === pubRes.body.publication.id)
        .map((r) => r.memberId);
      expect(recipientMemberIds).not.toContain(departedMember.id);
    });

    it("[部门受众] DEPARTMENTS=['photo'] 只覆盖 photo 部门 ACTIVE 成员", async () => {
      const token = await tokenFor(chair);
      const photoMember = makeMember({ department: "photo", status: "active" });
      const videoMember = makeMember({ department: "video", status: "active" });
      harness.db.members.push(photoMember, videoMember);

      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, audienceKind: "DEPARTMENTS", audienceValues: ["photo"] });
      const id = createRes.body.announcement.id as string;

      const pubRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "BROADCAST" })
        .expect(201);

      const recipientMemberIds = harness.db.announcementRecipients
        .filter((r) => r.publicationId === pubRes.body.publication.id)
        .map((r) => r.memberId);
      expect(recipientMemberIds).toContain(photoMember.id);
      expect(recipientMemberIds).not.toContain(videoMember.id);
    });

    it("[角色受众] ROLES=['staff'] 只覆盖 staff 角色 ACTIVE 成员", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, audienceKind: "ROLES", audienceValues: ["staff"] });
      const id = createRes.body.announcement.id as string;

      const pubRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "BROADCAST" })
        .expect(201);

      const recipientMemberIds = harness.db.announcementRecipients
        .filter((r) => r.publicationId === pubRes.body.publication.id)
        .map((r) => r.memberId);
      expect(recipientMemberIds).toContain(staff.id);
      expect(recipientMemberIds).not.toContain(chair.id);
      expect(recipientMemberIds).not.toContain(departmentHead.id);
    });

    it("[recipient唯一] 同一 publication 内不产生重复 (publicationId, memberId) 行", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, audienceKind: "ALL_MEMBERS" });
      const id = createRes.body.announcement.id as string;

      const pubRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "BROADCAST" })
        .expect(201);

      const rows = harness.db.announcementRecipients.filter(
        (r) => r.publicationId === pubRes.body.publication.id,
      );
      const uniqueKeys = new Set(rows.map((r) => `${r.publicationId}:${r.memberId}`));
      expect(uniqueKeys.size).toBe(rows.length);
    });

    it("[无修改重复发布拒] 未产生新 revision 就再次发布 → 409 NO_UNPUBLISHED_CHANGES", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send(VALID_BODY);
      const id = createRes.body.announcement.id as string;

      await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "BROADCAST" })
        .expect(201);

      const res = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "SILENT" })
        .expect(409);
      expect(res.body.error.code).toBe("NO_UNPUBLISHED_CHANGES");
    });

    it("[correction两模式] 改后新发布可用 SILENT（recipientCount=0）或 BROADCAST（重新冻结受众）", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, audienceKind: "ALL_MEMBERS" });
      const id = createRes.body.announcement.id as string;

      await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "BROADCAST" })
        .expect(201);

      // correction：先 PATCH 产生新 revision，再用 SILENT 发布 —— 不冻结受众。
      await request(harness.app.getHttpServer() as never)
        .patch(`/announcements/${id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, title: "更正版标题", expectedVersion: 1 })
        .expect(200);

      const silentPubRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "SILENT" })
        .expect(201);
      expect(silentPubRes.body.publication.recipientCount).toBe(0);
      expect(silentPubRes.body.publication.deliveryMode).toBe("SILENT");
      const silentRecipientRows = harness.db.announcementRecipients.filter(
        (r) => r.publicationId === silentPubRes.body.publication.id,
      );
      expect(silentRecipientRows).toHaveLength(0);

      // 再次 correction + BROADCAST：重新冻结受众。
      await request(harness.app.getHttpServer() as never)
        .patch(`/announcements/${id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, title: "再次更正版标题", expectedVersion: 2 })
        .expect(200);

      const activeCount = harness.db.members.filter((m) => m.status === "active").length;
      const broadcastPubRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "BROADCAST" })
        .expect(201);
      expect(broadcastPubRes.body.publication.recipientCount).toBe(activeCount);
      expect(broadcastPubRes.body.publication.sequence).toBe(3);
    });

    it("[四身份权限] 部长/干事发布 → 403 FORBIDDEN_ROLE", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send(VALID_BODY);
      const id = createRes.body.announcement.id as string;

      const dhRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${await tokenFor(departmentHead)}`)
        .send({ deliveryMode: "BROADCAST" });
      expect(dhRes.status).toBe(403);
      expect(dhRes.body.error.code).toBe("FORBIDDEN_ROLE");

      const staffRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${await tokenFor(staff)}`)
        .send({ deliveryMode: "BROADCAST" });
      expect(staffRes.status).toBe(403);
      expect(staffRes.body.error.code).toBe("FORBIDDEN_ROLE");
    });
  });

  // -----------------------------------------------------------------
  // POST /announcements/:id/archive
  // -----------------------------------------------------------------
  describe("POST /announcements/:id/archive", () => {
    it("[正常/幂等] DRAFT 归档 → ARCHIVED；重复调用仍 201 且状态不变（幂等）", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send(VALID_BODY);
      const id = createRes.body.announcement.id as string;

      const firstRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/archive`)
        .set("Authorization", `Bearer ${token}`)
        .expect(201);
      expect(firstRes.body.announcement.status).toBe("ARCHIVED");

      const secondRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/archive`)
        .set("Authorization", `Bearer ${token}`)
        .expect(201);
      expect(secondRes.body.announcement.status).toBe("ARCHIVED");
    });

    it("[终态不可恢复] PUBLISHED 公告归档后，再无法通过任何端点回到 DRAFT/PUBLISHED", async () => {
      const token = await tokenFor(chair);
      const createRes = await request(harness.app.getHttpServer() as never)
        .post("/announcements")
        .set("Authorization", `Bearer ${token}`)
        .send(VALID_BODY);
      const id = createRes.body.announcement.id as string;

      await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/publications`)
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "BROADCAST" })
        .expect(201);

      const archiveRes = await request(harness.app.getHttpServer() as never)
        .post(`/announcements/${id}/archive`)
        .set("Authorization", `Bearer ${token}`)
        .expect(201);
      expect(archiveRes.body.announcement.status).toBe("ARCHIVED");

      const getRes = await request(harness.app.getHttpServer() as never)
        .get(`/announcements/${id}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      expect(getRes.body.announcement.status).toBe("ARCHIVED");

      const patchRes = await request(harness.app.getHttpServer() as never)
        .patch(`/announcements/${id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, expectedVersion: 1 });
      expect(patchRes.status).toBe(409);
      expect(patchRes.body.error.code).toBe("ANNOUNCEMENT_ARCHIVED");
    });
  });

  // -----------------------------------------------------------------
  // C-INPUT（docs/17 波C 表格）：非 UUID 的 `:id` → 400 VALIDATION_FAILED，
  // 不再触发 Postgres 22P02 500。`GET /:id/publications/:publicationId/
  // delivery-stats` 已在 `announcement-delivery-stats.spec.ts` 覆盖（该端点
  // 的校验早于本卡存在于 `announcement.service.ts:319`），本处只补另外 4 个
  // 此前零校验的端点。
  // -----------------------------------------------------------------
  describe("C-INPUT：非 UUID 路径参数 → 400（不是 500）", () => {
    it("[GET /:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const res = await request(harness.app.getHttpServer() as never)
        .get("/announcements/not-a-uuid")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[PATCH /:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const res = await request(harness.app.getHttpServer() as never)
        .patch("/announcements/not-a-uuid")
        .set("Authorization", `Bearer ${token}`)
        .send({ ...VALID_BODY, expectedVersion: 1 });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /:id/publications] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const res = await request(harness.app.getHttpServer() as never)
        .post("/announcements/not-a-uuid/publications")
        .set("Authorization", `Bearer ${token}`)
        .send({ deliveryMode: "BROADCAST" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /:id/archive] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const res = await request(harness.app.getHttpServer() as never)
        .post("/announcements/not-a-uuid/archive")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });
});
