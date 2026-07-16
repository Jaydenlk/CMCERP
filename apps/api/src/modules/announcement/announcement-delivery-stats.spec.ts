// D16 管理端投递统计端点测试 — 任务卡《ANN-2 D16 管理端投递统计端点
// (announcement/ 侧)》§11 中 D16 相关用例：权限矩阵 403/401、IDOR 404 对象
// 错配、统计不变量断言、四桶+五桶口径、不返回 memberId 列表。
//
// 范围声明（任务卡逐字）：本文件只测 `AnnouncementController`/
// `AnnouncementService.getPublicationDeliveryStats()` 的权限/IDOR/响应包装
// 层——不测聚合 SQL（那是 `notification/announcement-delivery/` 里锁定服务
// `AnnouncementDeliveryStatsService` 的实现，由并行 gpt 线负责，本 worktree
// 里该目录尚不存在）。本文件通过覆盖 DI token
// `ANNOUNCEMENT_DELIVERY_STATS_SERVICE` 注入一个可编程的假实现（fixture
// 返回值/断言调用参数），验证 controller→service 这一层的行为是否符合
// docs/17d §7/§8 契约，不依赖真实数据库聚合。
//
// 待集成复跑标注：本文件全部用例本身"可独立跑"（不需要真实 Postgres、不需要
// notification/ 侧任何文件），但它们验证的是"controller 正确调用锁定接口"，
// 不能替代"锁定接口本身聚合口径是否正确"的验证——那部分测试属于
// `notification/announcement-delivery/` 侧范围。集成阶段（两条线合流后）
// leader 应额外跑一轮端到端真实统计断言（真实创建 publication+recipient+
// attempt 行→调用真实端点→核对数字），交付报告"待集成复跑的测试列表"一节
// 逐条列出。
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

const TEST_JWT_SECRET = "announcement-delivery-stats-spec-test-secret-not-for-prod-77f";

const FIXTURE_STATS: AnnouncementDeliveryStats = {
  totalRecipients: 5,
  feishu: { sent: 1, waitingBinding: 1, failed: 2, pending: 1 },
  inApp: { delivered: 5, read: 3, unread: 2, failed: 0, pending: 0 },
};

/** 可编程假实现：记录调用参数（供 IDOR/参数透传断言），返回值可按用例覆盖。 */
class FakeDeliveryStatsService implements AnnouncementDeliveryStatsService {
  calls: string[] = [];
  nextResult: AnnouncementDeliveryStats = FIXTURE_STATS;

  async getPublicationDeliveryStats(publicationId: string): Promise<AnnouncementDeliveryStats> {
    this.calls.push(publicationId);
    return this.nextResult;
  }
}

interface TestHarness {
  app: INestApplication;
  db: FakeAnnouncementDb;
  jwtService: JwtService;
  fakeStatsService: FakeDeliveryStatsService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeAnnouncementDb();
  const redis = new RedisMock();
  const fakeStatsService = new FakeDeliveryStatsService();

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
      // 覆盖 `announcement.module.ts` 的占位 `useFactory`（那个占位在被真正
      // 调用时会 reject）——测试内用可编程 fake 顶替，只测 controller/service
      // 的权限/IDOR/响应包装层（任务卡逐字允许的 mock 范围）。
      { provide: ANNOUNCEMENT_DELIVERY_STATS_SERVICE, useValue: fakeStatsService },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  return { app, db, jwtService, fakeStatsService };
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

describe("D16 管理端投递统计端点（GET /announcements/:id/publications/:publicationId/delivery-stats）", () => {
  let harness: TestHarness;
  let chair: Member;
  let instructor: Member;
  let departmentHead: Member;
  let staff: Member;
  let sysAdminOnlyStaff: Member;
  let announcement: Announcement;
  let publication: AnnouncementPublication;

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
    publication = makePublication({ announcementId: announcement.id });
    harness.db.announcements.push(announcement);
    harness.db.announcementPublications.push(publication);
  });

  afterEach(async () => {
    await harness.app.close();
  });

  async function tokenFor(member: Member): Promise<string> {
    return issueToken(harness.jwtService, member.id);
  }

  function statsUrl(announcementId: string, publicationId: string): string {
    return `/announcements/${announcementId}/publications/${publicationId}/delivery-stats`;
  }

  // -----------------------------------------------------------------
  // 正常路径 + 响应包装/口径
  // -----------------------------------------------------------------
  it("[正常] 主席请求 → 200，响应体 {data: stats} 包装，四桶+五桶口径逐一透传", async () => {
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, publication.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.data).toEqual(FIXTURE_STATS);
    expect(res.body.data.totalRecipients).toBe(5);
    expect(res.body.data.feishu).toEqual({ sent: 1, waitingBinding: 1, failed: 2, pending: 1 });
    expect(res.body.data.inApp).toEqual({ delivered: 5, read: 3, unread: 2, failed: 0, pending: 0 });
  });

  it("[正常] 指导老师请求 → 200", async () => {
    const token = await tokenFor(instructor);
    await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, publication.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
  });

  it("[统计不变量] read+unread=delivered 在响应体中恒成立（透传断言，聚合本身由锁定服务负责）", async () => {
    harness.fakeStatsService.nextResult = {
      totalRecipients: 5,
      feishu: { sent: 0, waitingBinding: 0, failed: 0, pending: 5 },
      inApp: { delivered: 5, read: 3, unread: 2, failed: 0, pending: 0 },
    };
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, publication.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.data.inApp.read + res.body.data.inApp.unread).toBe(
      res.body.data.inApp.delivered,
    );
  });

  it("[部分失败口径] feishu.sent=1/feishu.failed=2 等分桶明细逐一相等，不被合并成模糊态", async () => {
    harness.fakeStatsService.nextResult = {
      totalRecipients: 3,
      feishu: { sent: 1, waitingBinding: 0, failed: 2, pending: 0 },
      inApp: { delivered: 0, read: 0, unread: 0, failed: 0, pending: 3 },
    };
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, publication.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.data.feishu.sent).toBe(1);
    expect(res.body.data.feishu.failed).toBe(2);
  });

  it("[不返回微信桶] 响应体不含 wechat 字段（连空对象也不含）", async () => {
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, publication.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.data.wechat).toBeUndefined();
    expect(Object.keys(res.body.data).sort()).toEqual(["feishu", "inApp", "totalRecipients"].sort());
  });

  it("[不合成字段] 响应体不含任何百分比/总成功率字段", async () => {
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, publication.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const json = JSON.stringify(res.body);
    expect(json).not.toMatch(/percent|percentage|successRate|rate/i);
  });

  it("[不返回memberId列表] 响应体不含任何成员标识数组/姓名字段（docs/17d §8.5）", async () => {
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, publication.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.data.memberIds).toBeUndefined();
    expect(res.body.data.recipients).toBeUndefined();
    expect(res.body.data.names).toBeUndefined();
  });

  // -----------------------------------------------------------------
  // 权限矩阵（403/401，对齐 ANN-1）
  // -----------------------------------------------------------------
  it("[权限矩阵] 部长/干事/纯isSystemAdmin → 403 FORBIDDEN_ROLE；主席/指导老师 → 200", async () => {
    const dhRes = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, publication.id))
      .set("Authorization", `Bearer ${await tokenFor(departmentHead)}`);
    expect(dhRes.status).toBe(403);
    expect(dhRes.body.error.code).toBe("FORBIDDEN_ROLE");

    const staffRes = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, publication.id))
      .set("Authorization", `Bearer ${await tokenFor(staff)}`);
    expect(staffRes.status).toBe(403);
    expect(staffRes.body.error.code).toBe("FORBIDDEN_ROLE");

    const saOnlyRes = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, publication.id))
      .set("Authorization", `Bearer ${await tokenFor(sysAdminOnlyStaff)}`);
    expect(saOnlyRes.status).toBe(403);
    expect(saOnlyRes.body.error.code).toBe("FORBIDDEN_ROLE");

    const chairRes = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, publication.id))
      .set("Authorization", `Bearer ${await tokenFor(chair)}`);
    expect(chairRes.status).toBe(200);
  });

  it("[401非404] 未登录（无 token）→ 401，不是 404", async () => {
    const res = await request(harness.app.getHttpServer() as never).get(
      statsUrl(announcement.id, publication.id),
    );
    expect(res.status).toBe(401);
    expect(res.status).not.toBe(404);
  });

  it("[权限先于IDOR] 部长访问一个跨 announcement 错配的 publicationId 仍 403（权限门在 IDOR 校验之前，不泄露 publication 是否存在）", async () => {
    const otherAnnouncement = makeAnnouncement();
    harness.db.announcements.push(otherAnnouncement);
    const otherPublication = makePublication({ announcementId: otherAnnouncement.id });
    harness.db.announcementPublications.push(otherPublication);

    const res = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, otherPublication.id))
      .set("Authorization", `Bearer ${await tokenFor(departmentHead)}`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
    // 未调用锁定服务——权限门在 IDOR 校验/聚合调用之前短路。
    expect(harness.fakeStatsService.calls).toHaveLength(0);
  });

  // -----------------------------------------------------------------
  // IDOR：嵌套资源归属校验（docs/17d §8.2 铁律）
  // -----------------------------------------------------------------
  it("[IDOR] publicationId 属于另一个 announcement → 404 PUBLICATION_NOT_FOUND，不返回其他公告的统计数据", async () => {
    const otherAnnouncement = makeAnnouncement();
    harness.db.announcements.push(otherAnnouncement);
    const otherPublication = makePublication({ announcementId: otherAnnouncement.id });
    harness.db.announcementPublications.push(otherPublication);

    // 用第一个 announcement 的 id，配第二个 announcement 下的 publicationId
    // ——路径参数错配，必须 404，不能因为 publicationId 本身存在就放行。
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, otherPublication.id))
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("PUBLICATION_NOT_FOUND");
    // 锁定服务不应被调用——IDOR 校验必须在聚合调用之前短路，不能"先查再发现
    // 不该给"，避免不必要的聚合查询甚至潜在的信息泄露窗口。
    expect(harness.fakeStatsService.calls).toHaveLength(0);
  });

  it("[IDOR] publicationId 不存在 → 404 PUBLICATION_NOT_FOUND", async () => {
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, randomUUID()))
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("PUBLICATION_NOT_FOUND");
  });

  it("[IDOR] announcementId 不存在但 publicationId 真实存在（仅按 publicationId 查询会误放行）→ 404 PUBLICATION_NOT_FOUND", async () => {
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(statsUrl(randomUUID(), publication.id))
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("PUBLICATION_NOT_FOUND");
    expect(harness.fakeStatsService.calls).toHaveLength(0);
  });

  // -----------------------------------------------------------------
  // 参数校验（400 VALIDATION_FAILED，非 UUID 路径参数）
  // -----------------------------------------------------------------
  it("[参数校验] announcementId 非 UUID → 400 VALIDATION_FAILED", async () => {
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(`/announcements/not-a-uuid/publications/${publication.id}/delivery-stats`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
  });

  it("[参数校验] publicationId 非 UUID → 400 VALIDATION_FAILED", async () => {
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(`/announcements/${announcement.id}/publications/not-a-uuid/delivery-stats`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
  });

  it("[参数校验] 两个路径参数均非 UUID → 400 VALIDATION_FAILED", async () => {
    const token = await tokenFor(chair);
    const res = await request(harness.app.getHttpServer() as never)
      .get(`/announcements/xx/publications/yy/delivery-stats`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
  });

  // -----------------------------------------------------------------
  // 调用透传：service 把 publicationId 原样传给锁定接口
  // -----------------------------------------------------------------
  it("[调用透传] service 用路径参数 publicationId（非 announcementId）调用锁定接口", async () => {
    const token = await tokenFor(chair);
    await request(harness.app.getHttpServer() as never)
      .get(statsUrl(announcement.id, publication.id))
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(harness.fakeStatsService.calls).toEqual([publication.id]);
  });

  // -----------------------------------------------------------------
  // 不改动既有路由：ANN-1 六端点仍然存在且未被本端点路由抢占
  // -----------------------------------------------------------------
  it("[不改既有路由] POST /:id/publications 仍是既有创建发布端点，未被 delivery-stats 路由影响", async () => {
    const token = await tokenFor(chair);
    const newAnnouncement = makeAnnouncement({ publishedRevisionNumber: null, status: "DRAFT" });
    harness.db.announcements.push(newAnnouncement);
    harness.db.announcementRevisions.push({
      id: randomUUID(),
      announcementId: newAnnouncement.id,
      revisionNumber: 1,
      title: "既有路由回归",
      bodyMarkdown: "正文",
      audienceKind: "ALL_MEMBERS",
      audienceValues: [],
      eventStartAt: null,
      eventEndAt: null,
      createdByMemberId: chair.id,
      createdAt: new Date(),
    } as AnnouncementRevision);

    const res = await request(harness.app.getHttpServer() as never)
      .post(`/announcements/${newAnnouncement.id}/publications`)
      .set("Authorization", `Bearer ${token}`)
      .send({ deliveryMode: "BROADCAST" });
    expect(res.status).toBe(201);
  });
});
