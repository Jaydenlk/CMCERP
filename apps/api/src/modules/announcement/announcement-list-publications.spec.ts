// `GET /announcements/:id/publications` 测试 — CONTENT-FE-1 遗留缺口②补：
// 前端此前只能从 `POST .../publications` 的响应体临时拿 `publicationId`，
// 刷新页面后历史发布记录不可恢复（admin-console `announcements/page.tsx`
// 头注释"已知契约取舍②"）。本文件覆盖：正常分页返回、权限矩阵（照抄 ANN-1
// 既有端点/D16 delivery-stats 端点的判据）、401 非 404、404（announcement
// 不存在）、400（非 UUID 路径参数）、以及归属校验的 mutation 自证——去掉
// service 里 `where: { announcementId: id }` 过滤会让"跨 announcement 不
// 泄露"这条断言变红。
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

const TEST_JWT_SECRET = "announcement-list-publications-spec-test-secret-not-for-prod-51a";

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
      // 本文件不测统计端点，只需让 DI 能解析（构造函数必需依赖）。
      {
        provide: ANNOUNCEMENT_DELIVERY_STATS_SERVICE,
        useValue: {
          async getPublicationDeliveryStats(): Promise<AnnouncementDeliveryStats> {
            throw new Error("本文件（GET /:id/publications 测试）不应调用 D16 统计服务");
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

function makeAnnouncement(overrides: Partial<Announcement> = {}): Announcement {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    status: "PUBLISHED",
    currentRevisionNumber: 1,
    publishedRevisionNumber: 1,
    publicVisible: false,
    createdByMemberId: randomUUID(),
    version: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Announcement;
}

function makePublication(overrides: Partial<AnnouncementPublication> = {}): AnnouncementPublication {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    announcementId: overrides.announcementId ?? randomUUID(),
    revisionId: randomUUID(),
    sequence: 1,
    deliveryMode: "BROADCAST",
    recipientCount: 5,
    publishedByMemberId: randomUUID(),
    publishedAt: new Date(),
    ...overrides,
  } as AnnouncementPublication;
}

describe("GET /announcements/:id/publications（CONTENT-FE-1 遗留缺口②）", () => {
  let harness: TestHarness;
  let chair: Member;
  let instructor: Member;
  let departmentHead: Member;
  let staff: Member;
  let sysAdminOnlyStaff: Member;
  let announcement: Announcement;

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

    announcement = makeAnnouncement();
    harness.db.announcements.push(announcement);
  });

  afterEach(async () => {
    await harness.app.close();
  });

  async function tokenFor(member: Member): Promise<string> {
    return issueToken(harness.jwtService, member.id);
  }

  function listUrl(announcementId: string, qs = ""): string {
    return `/announcements/${announcementId}/publications${qs}`;
  }

  // -----------------------------------------------------------------
  // 正常路径
  // -----------------------------------------------------------------
  it("[正常] 主席请求 → 200，返回本 announcement 下的发布记录，按 sequence DESC 排序", async () => {
    const pub1 = makePublication({ announcementId: announcement.id, sequence: 1 });
    const pub2 = makePublication({ announcementId: announcement.id, sequence: 2 });
    harness.db.announcementPublications.push(pub1, pub2);

    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(listUrl(announcement.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0].id).toBe(pub2.id);
    expect(res.body.data[1].id).toBe(pub1.id);
    expect(res.body.meta).toEqual({ page: 1, pageSize: 20, total: 2 });
  });

  it("[正常] 指导老师请求 → 200", async () => {
    const token = await tokenFor(instructor);
    await request(harness.app.getHttpServer() as never)
      .get(listUrl(announcement.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
  });

  it("[分页] page/pageSize 生效，meta.total 反映全量而非本页条数", async () => {
    for (let i = 1; i <= 3; i += 1) {
      harness.db.announcementPublications.push(
        makePublication({ announcementId: announcement.id, sequence: i }),
      );
    }
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(listUrl(announcement.id, "?page=1&pageSize=2"))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.data).toHaveLength(2);
    expect(res.body.meta).toEqual({ page: 1, pageSize: 2, total: 3 });
  });

  it("[空列表] 该 announcement 尚无任何发布记录 → 200，data=[]，total=0（不是 404）", async () => {
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(listUrl(announcement.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.data).toEqual([]);
    expect(res.body.meta.total).toBe(0);
  });

  // -----------------------------------------------------------------
  // 权限矩阵（照抄 ANN-1/D16 既有判据）
  // -----------------------------------------------------------------
  it("[权限矩阵] 部长/干事/纯isSystemAdmin → 403 FORBIDDEN_ROLE；主席/指导老师 → 200", async () => {
    const dhRes = await request(harness.app.getHttpServer() as never)
      .get(listUrl(announcement.id))
      .set("Authorization", `Bearer ${await tokenFor(departmentHead)}`);
    expect(dhRes.status).toBe(403);
    expect(dhRes.body.error.code).toBe("FORBIDDEN_ROLE");

    const staffRes = await request(harness.app.getHttpServer() as never)
      .get(listUrl(announcement.id))
      .set("Authorization", `Bearer ${await tokenFor(staff)}`);
    expect(staffRes.status).toBe(403);
    expect(staffRes.body.error.code).toBe("FORBIDDEN_ROLE");

    const saOnlyRes = await request(harness.app.getHttpServer() as never)
      .get(listUrl(announcement.id))
      .set("Authorization", `Bearer ${await tokenFor(sysAdminOnlyStaff)}`);
    expect(saOnlyRes.status).toBe(403);
    expect(saOnlyRes.body.error.code).toBe("FORBIDDEN_ROLE");

    const chairRes = await request(harness.app.getHttpServer() as never)
      .get(listUrl(announcement.id))
      .set("Authorization", `Bearer ${await tokenFor(chair)}`);
    expect(chairRes.status).toBe(200);
  });

  it("[401非404] 未登录（无 token）→ 401，不是 404", async () => {
    const res = await request(harness.app.getHttpServer() as never).get(listUrl(announcement.id));
    expect(res.status).toBe(401);
    expect(res.status).not.toBe(404);
  });

  // -----------------------------------------------------------------
  // 404 / 400
  // -----------------------------------------------------------------
  it("[404] announcement 不存在 → 404 NOT_FOUND", async () => {
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(listUrl(randomUUID()))
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("[参数校验] :id 非 UUID → 400 VALIDATION_FAILED", async () => {
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get("/announcements/not-a-uuid/publications")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
  });

  // -----------------------------------------------------------------
  // 越权/归属校验 mutation 自证（docs 铁律：嵌套资源必须显式按父 id 过滤）
  // -----------------------------------------------------------------
  it("[越权/归属校验] 查 A 公告的发布列表不得包含 B 公告的发布记录（跨 announcement 不泄露）", async () => {
    const otherAnnouncement = makeAnnouncement();
    harness.db.announcements.push(otherAnnouncement);

    const ownPublication = makePublication({ announcementId: announcement.id, sequence: 1 });
    const otherPublication = makePublication({
      announcementId: otherAnnouncement.id,
      sequence: 1,
    });
    harness.db.announcementPublications.push(ownPublication, otherPublication);

    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(listUrl(announcement.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const returnedIds = (res.body.data as Array<{ id: string }>).map((p) => p.id);
    // [MUTATION 锚点] 若 `listPublications()` 的 `publicationRepo.findAndCount()`
    // 被改为去掉 `where: { announcementId: id }` 过滤（例如误写成不带 where
    // 的分页查询），本断言（其他 announcement 的发布记录不该出现）会变红——
    // 会把 `otherPublication` 也一并返回，构成跨资源越权泄露。
    expect(returnedIds).toContain(ownPublication.id);
    expect(returnedIds).not.toContain(otherPublication.id);
    expect(res.body.meta.total).toBe(1);
  });

  it("[越权] :id 指向真实存在的其他 announcement，但用它去查——只应看到那个 announcement 自己的发布记录，不会因为顺序或数量巧合而串数据", async () => {
    const otherAnnouncement = makeAnnouncement();
    harness.db.announcements.push(otherAnnouncement);

    const ownPub1 = makePublication({ announcementId: announcement.id, sequence: 1 });
    const ownPub2 = makePublication({ announcementId: announcement.id, sequence: 2 });
    const otherPub1 = makePublication({ announcementId: otherAnnouncement.id, sequence: 1 });
    harness.db.announcementPublications.push(ownPub1, ownPub2, otherPub1);

    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(listUrl(otherAnnouncement.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].id).toBe(otherPub1.id);
    expect(res.body.meta.total).toBe(1);
  });

  // -----------------------------------------------------------------
  // 不改既有路由
  // -----------------------------------------------------------------
  it("[不改既有路由] POST /:id/publications（创建发布）仍正常工作，未被新 GET 路由影响", async () => {
    const draftAnnouncement = makeAnnouncement({
      status: "DRAFT",
      publishedRevisionNumber: null,
    });
    harness.db.announcements.push(draftAnnouncement);
    harness.db.announcementRevisions.push({
      id: randomUUID(),
      announcementId: draftAnnouncement.id,
      revisionNumber: 1,
      title: "回归验证",
      bodyMarkdown: "正文",
      audienceKind: "ALL_MEMBERS",
      audienceValues: [],
      eventStartAt: null,
      eventEndAt: null,
      createdByMemberId: chair.id,
      createdAt: new Date(),
    } as AnnouncementRevision);

    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .post(`/announcements/${draftAnnouncement.id}/publications`)
      .set("Authorization", `Bearer ${token}`)
      .send({ deliveryMode: "BROADCAST" });
    expect(res.status).toBe(201);
  });
});
