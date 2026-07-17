// `landing.spec.ts` — 派工 prompt《验收》①锚定测试 ≥16 条：区块字段校验
// （超长拒/HTML拒/javascript:URL拒/heroAssetId非法fileId拒）、单一
// published（publish 后旧 published 被替换）、历史复制成 draft、权限矩阵
// 四身份、编辑建新 revision 不改旧。
//
// Mutation 自证×2（派工 prompt《验收》②逐字）：
//   1. 掏权限判断（`assertChairOrInstructor`）→ 部长编辑测试红
//   2. 掏 HTML 拒绝校验（`assertNoRawHtmlOrScript`/`HTML_TAG_PATTERN`）→
//      `<script>` 注入测试红
// 两处均在服务/校验实现文件里，对应测试见下方标注 "[MUTATION-n]"；mutation
// 复跑过程记录在交付报告 `FIX-LAND1.md`。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { LandingController } from "./landing.controller";
import { LandingService } from "./landing.service";
import { LandingContent } from "./entities/landing-content.entity";
import { LandingRevision } from "./entities/landing-revision.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { FakeLandingDb, makeFakeRepo } from "./test-support/fake-landing-db";
import { FilesService } from "../files/files.service";
import type { UploadedFileEntityType } from "../files/entities/uploaded-file.entity";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

const TEST_JWT_SECRET = "landing-spec-test-secret-not-for-production-71a";

interface BindToEntityCall {
  fileId: string;
  entityType: UploadedFileEntityType;
  entityId: string;
}

interface TestHarness {
  app: INestApplication;
  db: FakeLandingDb;
  jwtService: JwtService;
  existingFileIds: Set<string>;
  bindToEntityCalls: BindToEntityCall[];
}

/**
 * 供测试注入的最小 `FilesService` 替身——实现 `LandingService` 实际调用的
 * `assertFileExists()`（同真实实现语义：不存在则抛错）与 `bindToEntity()`
 * （G62 新增调用：本替身只记录调用参数供断言，不做真实持久化——真实
 * `FilesService.bindToEntity()` 行为已由 `../files/files.spec.ts` 自己的
 * 锚定测试覆盖，本文件只需证明 `LandingService` 确实发起了这次调用）。
 */
function makeFakeFilesService(
  existingFileIds: Set<string>,
  bindToEntityCalls: BindToEntityCall[],
): Pick<FilesService, "assertFileExists" | "bindToEntity"> {
  return {
    async assertFileExists(fileId: string): Promise<void> {
      if (!existingFileIds.has(fileId)) {
        throw new Error("NOT_FOUND");
      }
    },
    async bindToEntity(
      fileId: string,
      entityType: UploadedFileEntityType,
      entityId: string,
    ): Promise<void> {
      bindToEntityCalls.push({ fileId, entityType, entityId });
    },
  };
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeLandingDb();
  const redis = new RedisMock();
  const existingFileIds = new Set<string>();
  const bindToEntityCalls: BindToEntityCall[] = [];

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [LandingController],
    providers: [
      LandingService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
      { provide: getRepositoryToken(LandingContent), useValue: makeFakeRepo(db.landingContents) },
      { provide: getRepositoryToken(LandingRevision), useValue: makeFakeRepo(db.landingRevisions) },
      { provide: FilesService, useValue: makeFakeFilesService(existingFileIds, bindToEntityCalls) },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  return { app, db, jwtService, existingFileIds, bindToEntityCalls };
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

function validBlockBody(overrides: Record<string, unknown> = {}) {
  return {
    hero: {
      eyebrow: "本周精选",
      title: "光影记录社",
      subtitle: "记录校园每一个值得留下的瞬间",
      primaryCtaLabel: "了解更多",
      primaryCtaHref: "/about",
      heroAssetId: null,
    },
    recruitment: {
      enabled: true,
      title: "招新进行中",
      body: "欢迎加入我们，一起记录精彩瞬间。",
      ctaLabel: "立即报名",
      ctaHref: "/recruitment",
      startsAt: null,
      endsAt: null,
    },
    announcementSection: {
      enabled: true,
      heading: "最新公告",
      maxItems: 3,
    },
    featuredWorksSection: {
      enabled: true,
      heading: "精选作品",
      maxItems: 6,
    },
    footer: {
      contactText: "联系我们：contact@example.com",
      links: [{ label: "官网", href: "https://example.com" }],
    },
    ...overrides,
  };
}

describe("landing 模块（docs/17 §2 LAND-1，全部 3 端点）", () => {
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
  // GET /landing
  // -----------------------------------------------------------------
  describe("GET /landing", () => {
    it("[正常/首次创建] 主席首次 GET → 200，自动创建单例 draft（无 published）", async () => {
      const token = await tokenFor(chair);
      const res = await request(harness.app.getHttpServer() as never)
        .get("/landing")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.content.publishedRevisionId).toBeNull();
      expect(res.body.draftRevision).toBeDefined();
      expect(res.body.publishedRevision).toBeNull();
    });

    it("[401非404] 未登录（无 token）→ 401，不是 404", async () => {
      const res = await request(harness.app.getHttpServer() as never).get("/landing");
      expect(res.status).toBe(401);
      expect(res.status).not.toBe(404);
    });
  });

  // -----------------------------------------------------------------
  // PATCH /landing
  // -----------------------------------------------------------------
  describe("PATCH /landing", () => {
    it("[正常/创建新revision] 主席编辑 → 200，revisionNumber 递增", async () => {
      const token = await tokenFor(chair);
      // 首次 GET 触发单例创建（rev1）。
      await request(harness.app.getHttpServer() as never)
        .get("/landing")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      const res = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody())
        .expect(200);

      expect(res.body.revision.revisionNumber).toBe(2);
      expect(res.body.revision.heroTitle).toBe("光影记录社");
      expect(res.body.content.draftRevisionId).toBe(res.body.revision.id);
    });

    it("[编辑建新revision不改旧] PATCH 两次，旧 revision 行内容不变", async () => {
      const token = await tokenFor(chair);
      const firstPatch = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ hero: { ...validBlockBody().hero, title: "第一版标题" } }))
        .expect(200);
      const firstRevisionId = firstPatch.body.revision.id as string;

      await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ hero: { ...validBlockBody().hero, title: "第二版标题" } }))
        .expect(200);

      const oldRevision = harness.db.landingRevisions.find((r) => r.id === firstRevisionId);
      expect(oldRevision).toBeDefined();
      expect(oldRevision!.heroTitle).toBe("第一版标题");
    });

    it("[边界×5] 各字段恰好上限 → 200；超 1 字符 → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);

      const okBody = validBlockBody({
        hero: {
          eyebrow: "标".repeat(40),
          title: "标".repeat(60),
          subtitle: "标".repeat(200),
          primaryCtaLabel: "标".repeat(20),
          primaryCtaHref: "/ok",
          heroAssetId: null,
        },
      });
      await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(okBody)
        .expect(200);

      const failBody = validBlockBody({
        hero: {
          eyebrow: "标".repeat(41),
          title: "标",
          subtitle: "标",
          primaryCtaLabel: "标",
          primaryCtaHref: "/ok",
          heroAssetId: null,
        },
      });
      const failRes = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(failBody)
        .expect(400);
      expect(failRes.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[HTML拒绝/MUTATION-2锚点] hero.subtitle 含 <script> 标签 → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const body = validBlockBody({
        hero: {
          ...validBlockBody().hero,
          subtitle: "正文<script>alert(1)</script>结尾",
        },
      });
      // [MUTATION-2 锚点] 若 `landing-content.util.ts` 的
      // `HTML_TAG_PATTERN` 检测被掏空（不再调用/恒返回 false），本条会从
      // 400 变成 200，测试变红，证明 HTML 拒绝确实在校验。
      const res = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(body)
        .expect(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[javascript:URL拒绝] hero.primaryCtaHref 为 javascript: URL → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const body = validBlockBody({
        hero: { ...validBlockBody().hero, primaryCtaHref: "javascript:alert(1)" },
      });
      const res = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(body)
        .expect(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[href规则] http:// 非 https → 400；内部路径 /x 与 https:// 均 200", async () => {
      const token = await tokenFor(chair);

      const httpRes = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ hero: { ...validBlockBody().hero, primaryCtaHref: "http://example.com" } }))
        .expect(400);
      expect(httpRes.body.error.code).toBe("VALIDATION_FAILED");

      await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ hero: { ...validBlockBody().hero, primaryCtaHref: "/internal-page" } }))
        .expect(200);

      await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ hero: { ...validBlockBody().hero, primaryCtaHref: "https://external.example.com" } }))
        .expect(200);
    });

    it("[heroAssetId非法fileId拒] 不存在的 fileId → 400 HERO_ASSET_NOT_FOUND", async () => {
      const token = await tokenFor(chair);
      const body = validBlockBody({
        hero: { ...validBlockBody().hero, heroAssetId: randomUUID() },
      });
      const res = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(body)
        .expect(400);
      expect(res.body.error.code).toBe("HERO_ASSET_NOT_FOUND");
    });

    it("[heroAssetId合法fileId通过] 存在的 fileId → 200", async () => {
      const token = await tokenFor(chair);
      const existingFileId = randomUUID();
      harness.existingFileIds.add(existingFileId);
      const body = validBlockBody({
        hero: { ...validBlockBody().hero, heroAssetId: existingFileId },
      });
      const res = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(body)
        .expect(200);
      expect(res.body.revision.heroAssetId).toBe(existingFileId);
    });

    it("[G62次问题] PATCH 携带 heroAssetId → 调用 FilesService.bindToEntity(fileId, 'landing_hero', revision.id)，使 IC 角色预览不再 403", async () => {
      const token = await tokenFor(chair);
      const existingFileId = randomUUID();
      harness.existingFileIds.add(existingFileId);
      const body = validBlockBody({
        hero: { ...validBlockBody().hero, heroAssetId: existingFileId },
      });
      const res = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(body)
        .expect(200);

      expect(harness.bindToEntityCalls).toEqual([
        { fileId: existingFileId, entityType: "landing_hero", entityId: res.body.revision.id },
      ]);
    });

    it("[G62次问题] PATCH 不携带 heroAssetId（null）→ 不调用 bindToEntity", async () => {
      const token = await tokenFor(chair);
      await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody())
        .expect(200);

      expect(harness.bindToEntityCalls).toEqual([]);
    });

    it("[AnnouncementSection.maxItems边界] 1..6 通过；0 与 7 均 400", async () => {
      const token = await tokenFor(chair);
      await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ announcementSection: { enabled: true, heading: "公告", maxItems: 6 } }))
        .expect(200);

      const tooLow = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ announcementSection: { enabled: true, heading: "公告", maxItems: 0 } }))
        .expect(400);
      expect(tooLow.body.error.code).toBe("VALIDATION_FAILED");

      const tooHigh = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ announcementSection: { enabled: true, heading: "公告", maxItems: 7 } }))
        .expect(400);
      expect(tooHigh.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[FeaturedWorksSection.maxItems边界] 1..12 通过；13 拒", async () => {
      const token = await tokenFor(chair);
      await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ featuredWorksSection: { enabled: true, heading: "作品", maxItems: 12 } }))
        .expect(200);

      const tooHigh = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ featuredWorksSection: { enabled: true, heading: "作品", maxItems: 13 } }))
        .expect(400);
      expect(tooHigh.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[Footer.links最多5个] 6 个链接 → 400 VALIDATION_FAILED", async () => {
      const token = await tokenFor(chair);
      const links = Array.from({ length: 6 }, (_, i) => ({ label: `链接${i}`, href: "/x" }));
      const res = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ footer: { contactText: "联系方式", links } }))
        .expect(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[四身份权限] 主席/指导老师 200；部长/干事/纯SA 403 FORBIDDEN_ROLE", async () => {
      const chairRes = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${await tokenFor(chair)}`)
        .send(validBlockBody());
      expect(chairRes.status).toBe(200);

      const instructorRes = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${await tokenFor(instructor)}`)
        .send(validBlockBody());
      expect(instructorRes.status).toBe(200);

      // [MUTATION-1 锚点] 掏空 `assertChairOrInstructor` 判断 → 本条会从
      // 403 变成 200，测试变红，证明权限门确实在守卫。
      const dhRes = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${await tokenFor(departmentHead)}`)
        .send(validBlockBody());
      expect(dhRes.status).toBe(403);
      expect(dhRes.body.error.code).toBe("FORBIDDEN_ROLE");

      const staffRes = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${await tokenFor(staff)}`)
        .send(validBlockBody());
      expect(staffRes.status).toBe(403);
      expect(staffRes.body.error.code).toBe("FORBIDDEN_ROLE");

      const saOnlyRes = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${await tokenFor(sysAdminOnlyStaff)}`)
        .send(validBlockBody());
      expect(saOnlyRes.status).toBe(403);
      expect(saOnlyRes.body.error.code).toBe("FORBIDDEN_ROLE");
    });

    it("[401非404] 未登录 PATCH → 401，不是 404", async () => {
      const res = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .send(validBlockBody());
      expect(res.status).toBe(401);
      expect(res.status).not.toBe(404);
    });
  });

  // -----------------------------------------------------------------
  // POST /landing/publish
  // -----------------------------------------------------------------
  describe("POST /landing/publish", () => {
    it("[正常] 首次 publish → publishedRevisionId 等于当时 draftRevisionId", async () => {
      const token = await tokenFor(chair);
      const patchRes = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody())
        .expect(200);
      const draftRevisionId = patchRes.body.content.draftRevisionId as string;

      const pubRes = await request(harness.app.getHttpServer() as never)
        .post("/landing/publish")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(pubRes.body.content.publishedRevisionId).toBe(draftRevisionId);
      expect(pubRes.body.publishedRevision.id).toBe(draftRevisionId);
    });

    it("[单一published] 第二次 publish 后，旧 published 指针被新值完全替换（不是并存两个）", async () => {
      const token = await tokenFor(chair);
      await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ hero: { ...validBlockBody().hero, title: "第一版" } }))
        .expect(200);
      const firstPub = await request(harness.app.getHttpServer() as never)
        .post("/landing/publish")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      const firstPublishedId = firstPub.body.content.publishedRevisionId as string;

      const secondPatch = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ hero: { ...validBlockBody().hero, title: "第二版" } }))
        .expect(200);
      const secondRevisionId = secondPatch.body.revision.id as string;

      const secondPub = await request(harness.app.getHttpServer() as never)
        .post("/landing/publish")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(secondPub.body.content.publishedRevisionId).toBe(secondRevisionId);
      expect(secondPub.body.content.publishedRevisionId).not.toBe(firstPublishedId);

      // 库内 `landing_contents` 全库只有一行，且其 publishedRevisionId 此刻
      // 只能是第二版——不存在"新旧两个 published 同时生效"的记录。
      expect(harness.db.landingContents).toHaveLength(1);
      expect(harness.db.landingContents[0].publishedRevisionId).toBe(secondRevisionId);
    });

    it("[历史复制成draft] publish 后 GET 返回的 draftRevision 与 publishedRevision 内容一致（编辑起点=已发布内容）", async () => {
      const token = await tokenFor(chair);
      await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ hero: { ...validBlockBody().hero, title: "发布版标题" } }))
        .expect(200);
      await request(harness.app.getHttpServer() as never)
        .post("/landing/publish")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      const getRes = await request(harness.app.getHttpServer() as never)
        .get("/landing")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(getRes.body.draftRevision.heroTitle).toBe("发布版标题");
      expect(getRes.body.publishedRevision.heroTitle).toBe("发布版标题");
      expect(getRes.body.content.draftRevisionId).toBe(getRes.body.content.publishedRevisionId);

      // 再次编辑：新建 revision 挂为新 draft，published 指针不动（"复制成
      // draft"体现为新 draft 由已发布内容为起点产生，而不是清空重来）。
      const patchAgain = await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody({ hero: { ...validBlockBody().hero, title: "修改后的草稿标题" } }))
        .expect(200);

      expect(patchAgain.body.content.draftRevisionId).not.toBe(patchAgain.body.content.publishedRevisionId);
      expect(patchAgain.body.content.publishedRevisionId).toBe(getRes.body.content.publishedRevisionId);
    });

    it("[四身份权限] 部长/干事 publish → 403 FORBIDDEN_ROLE", async () => {
      const token = await tokenFor(chair);
      await request(harness.app.getHttpServer() as never)
        .patch("/landing")
        .set("Authorization", `Bearer ${token}`)
        .send(validBlockBody())
        .expect(200);

      const dhRes = await request(harness.app.getHttpServer() as never)
        .post("/landing/publish")
        .set("Authorization", `Bearer ${await tokenFor(departmentHead)}`);
      expect(dhRes.status).toBe(403);
      expect(dhRes.body.error.code).toBe("FORBIDDEN_ROLE");

      const staffRes = await request(harness.app.getHttpServer() as never)
        .post("/landing/publish")
        .set("Authorization", `Bearer ${await tokenFor(staff)}`);
      expect(staffRes.status).toBe(403);
      expect(staffRes.body.error.code).toBe("FORBIDDEN_ROLE");
    });

    it("[401非404] 未登录 publish → 401，不是 404", async () => {
      const res = await request(harness.app.getHttpServer() as never).post("/landing/publish");
      expect(res.status).toBe(401);
      expect(res.status).not.toBe(404);
    });
  });
});
