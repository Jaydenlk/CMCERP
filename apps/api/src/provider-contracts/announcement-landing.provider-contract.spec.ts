import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from "@nestjs/swagger";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import OpenAPIResponseValidator from "openapi-response-validator";
import request from "supertest";

import { AnnouncementController } from "../modules/announcement/announcement.controller";
import { AnnouncementService } from "../modules/announcement/announcement.service";
import { Announcement } from "../modules/announcement/entities/announcement.entity";
import { AnnouncementPublication } from "../modules/announcement/entities/announcement-publication.entity";
import { AnnouncementRecipient } from "../modules/announcement/entities/announcement-recipient.entity";
import { AnnouncementRevision } from "../modules/announcement/entities/announcement-revision.entity";
import {
  FakeAnnouncementDb,
  makeFakeRepo as makeFakeAnnouncementRepo,
} from "../modules/announcement/test-support/fake-announcement-db";
import {
  ANNOUNCEMENT_DELIVERY_STATS_SERVICE,
  type AnnouncementDeliveryStats,
  type AnnouncementDeliveryStatsService,
} from "../modules/announcement/announcement-delivery-stats.contract";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../modules/auth/auth.constants";
import { JwtStrategy } from "../modules/auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../modules/auth/token-blacklist.service";
import { FilesService } from "../modules/files/files.service";
import { LandingController } from "../modules/landing/landing.controller";
import { LandingService } from "../modules/landing/landing.service";
import { LandingContent } from "../modules/landing/entities/landing-content.entity";
import { LandingRevision } from "../modules/landing/entities/landing-revision.entity";
import {
  FakeLandingDb,
  makeFakeRepo as makeFakeLandingRepo,
} from "../modules/landing/test-support/fake-landing-db";
import { Member } from "../modules/org/entities/member.entity";
import { RoleAssignment } from "../modules/org/entities/role-assignment.entity";
import { VisibilityGuard } from "../modules/privacy/guards/visibility.guard";
import { PublicController } from "../modules/public/public.controller";
import { PublicRateLimiter } from "../modules/public/public-rate-limiter.service";
import { PublicService } from "../modules/public/public.service";
import {
  PUBLIC_PROJECTION_READER,
  PUBLIC_REDIS_CLIENT,
  type PublicProjectionReader,
} from "../modules/public/public.constants";

const TEST_JWT_SECRET = "k2-provider-contract-test-secret-not-for-production";
const API_PREFIX = "api/v1";
const MISSING_HERO_ASSET_ID = "00000000-0000-4000-8000-000000000099";

type HttpMethod = "get" | "post" | "patch";
type ValidatorSchema = ConstructorParameters<
  typeof OpenAPIResponseValidator
>[0]["responses"][string]["schema"];

interface ContractHarness<TDb> {
  app: INestApplication;
  db: TDb;
  jwtService: JwtService;
  document: OpenAPIObject;
}

interface CreatedAnnouncementResponse {
  announcement: { id: string };
}

function createOpenApiDocument(app: INestApplication): OpenAPIObject {
  return SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle("K-2 provider contracts").setVersion("1").build(),
    {
      operationIdFactory: (controllerKey, methodKey) => `${controllerKey}_${methodKey}`,
    },
  );
}

function assertResponseMatchesOpenApi(
  document: OpenAPIObject,
  path: string,
  method: HttpMethod,
  status: number,
  body: object,
): void {
  const operation = document.paths[path]?.[method];
  expect(operation).toBeDefined();

  const response = operation?.responses[String(status)];
  expect(response).toBeDefined();
  if (!response || "$ref" in response) {
    throw new Error(`Expected inline OpenAPI response for ${method.toUpperCase()} ${path} ${status}`);
  }

  const schema = response.content?.["application/json"]?.schema;
  expect(schema).toBeDefined();
  if (!schema) {
    throw new Error(`Missing application/json response schema for ${method.toUpperCase()} ${path} ${status}`);
  }

  const validator = new OpenAPIResponseValidator({
    responses: { [String(status)]: { schema: schema as ValidatorSchema } },
    components: document.components,
  });
  expect(validator.validateResponse(String(status), body)).toBeUndefined();
}

async function issueToken(jwtService: JwtService, memberId: string): Promise<string> {
  return jwtService.signAsync({ sub: memberId }, { jwtid: randomUUID() });
}

function makeMember(overrides: Partial<Member> = {}): Member {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    name: "K2契约测试成员",
    studentId: `K2-${id.slice(0, 8)}`,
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

async function buildAnnouncementHarness(): Promise<ContractHarness<FakeAnnouncementDb>> {
  const db = new FakeAnnouncementDb();
  // Postgres 的 @CreateDateColumn 会在 INSERT publication 时回填 publishedAt；
  // FakeAnnouncementDb 不模拟列默认值，provider harness 在 push 边界补齐该数据库行为。
  db.announcementPublications = new Proxy(db.announcementPublications, {
    get(target, property, receiver) {
      if (property !== "push") return Reflect.get(target, property, receiver) as unknown;
      return (...publications: AnnouncementPublication[]): number => {
        for (const publication of publications) publication.publishedAt ??= new Date();
        return target.push(...publications);
      };
    },
  });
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
      { provide: getRepositoryToken(Member), useValue: makeFakeAnnouncementRepo(db, db.members) },
      {
        provide: getRepositoryToken(RoleAssignment),
        useValue: makeFakeAnnouncementRepo(db, db.roleAssignments),
      },
      {
        provide: getRepositoryToken(Announcement),
        useValue: makeFakeAnnouncementRepo(db, db.announcements),
      },
      {
        provide: getRepositoryToken(AnnouncementRevision),
        useValue: makeFakeAnnouncementRepo(db, db.announcementRevisions),
      },
      {
        provide: getRepositoryToken(AnnouncementPublication),
        useValue: makeFakeAnnouncementRepo(db, db.announcementPublications),
      },
      {
        provide: getRepositoryToken(AnnouncementRecipient),
        useValue: makeFakeAnnouncementRepo(db, db.announcementRecipients),
      },
      // D16 依赖：本契约测试不覆盖统计端点，仅需让 `AnnouncementService`
      // DI 能解析（构造函数新增必需依赖）。
      {
        provide: ANNOUNCEMENT_DELIVERY_STATS_SERVICE,
        useValue: {
          async getPublicationDeliveryStats(): Promise<AnnouncementDeliveryStats> {
            throw new Error("本 provider-contract 测试不应调用 D16 统计服务");
          },
        } satisfies AnnouncementDeliveryStatsService,
      },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix(API_PREFIX);
  await app.init();
  return {
    app,
    db,
    jwtService: moduleRef.get(JwtService),
    document: createOpenApiDocument(app),
  };
}

async function buildLandingHarness(): Promise<ContractHarness<FakeLandingDb>> {
  const db = new FakeLandingDb();
  const redis = new RedisMock();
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
      { provide: getRepositoryToken(Member), useValue: makeFakeLandingRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeLandingRepo(db.roleAssignments) },
      { provide: getRepositoryToken(LandingContent), useValue: makeFakeLandingRepo(db.landingContents) },
      { provide: getRepositoryToken(LandingRevision), useValue: makeFakeLandingRepo(db.landingRevisions) },
      {
        provide: FilesService,
        useValue: {
          assertFileExists: async (fileId: string): Promise<void> => {
            if (fileId === MISSING_HERO_ASSET_ID) throw new Error("missing test asset");
          },
        },
      },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix(API_PREFIX);
  await app.init();
  return {
    app,
    db,
    jwtService: moduleRef.get(JwtService),
    document: createOpenApiDocument(app),
  };
}

async function buildPublicHarness(): Promise<ContractHarness<PublicProjectionReader>> {
  const reader: PublicProjectionReader = {
    async getLanding() {
      return {
        hero: { eyebrow: "精选", title: "媒体中心", subtitle: "记录校园", primaryCtaLabel: "了解更多", primaryCtaHref: "/about", heroImageUrl: null },
        recruitment: { enabled: false, title: "", body: "", ctaLabel: "", ctaHref: "/", startsAt: null, endsAt: null },
        announcementSection: { enabled: true, heading: "公告", maxItems: 3 },
        featuredWorksSection: { enabled: true, heading: "作品", maxItems: 6 },
        footer: { contactText: "联系我们", links: [] },
      };
    },
    async listAnnouncements() {
      return { data: [], total: 0 };
    },
    async getAnnouncement() {
      return {
        id: "11111111-1111-4111-8111-111111111111",
        title: "公开公告",
        bodyMarkdown: "公开正文",
        eventStartAt: null,
        eventEndAt: null,
        publishedAt: "2026-07-15T08:00:00.000Z",
      };
    },
    async listWorks() {
      return { data: [], total: 0 };
    },
    // G57：本契约测试不覆盖作品封面场景，恒返回 `null`（无封面），同
    // `listWorks()` 恒返回空列表一致的"最小占位实现"处理手法。
    async getWorkCoverFileId() {
      return null;
    },
    // G62：本契约测试不覆盖 landing hero 图场景，恒返回 `null`（无图），同
    // 上方 `getWorkCoverFileId()` 一致的"最小占位实现"处理手法。
    async getLandingHeroFileId() {
      return null;
    },
  };
  const redis = new RedisMock();
  await redis.flushall();
  const moduleRef = await Test.createTestingModule({
    imports: [JwtModule.register({ secret: TEST_JWT_SECRET })],
    controllers: [PublicController],
    providers: [
      PublicService,
      PublicRateLimiter,
      { provide: PUBLIC_PROJECTION_READER, useValue: reader },
      { provide: PUBLIC_REDIS_CLIENT, useValue: redis },
      // G57：`PublicService` 现注入 `FilesService`（作品封面字节读取），本契约
      // 测试不覆盖该场景，给最小占位实现（同上方 `buildLandingHarness()`
      // 对 `FilesService` 的处理手法一致，见该函数 `assertFileExists` 占位）。
      {
        provide: FilesService,
        useValue: {
          readForTrustedPublicServing: async () => null,
        },
      },
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix(API_PREFIX);
  app.set("trust proxy", true);
  await app.init();
  return { app, db: reader, jwtService: moduleRef.get(JwtService), document: createOpenApiDocument(app) };
}

const VALID_ANNOUNCEMENT = {
  title: "K-2 契约公告",
  bodyMarkdown: "由真实 AnnouncementService 产生响应。",
  audienceKind: "ALL_MEMBERS",
};

const VALID_LANDING = {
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
  announcementSection: { enabled: true, heading: "最新公告", maxItems: 3 },
  featuredWorksSection: { enabled: true, heading: "精选作品", maxItems: 6 },
  footer: {
    contactText: "联系我们：contact@example.com",
    links: [{ label: "官网", href: "https://example.com" }],
  },
};

describe("K-2 announcement/landing provider contracts", () => {
  let announcement: ContractHarness<FakeAnnouncementDb>;
  let landing: ContractHarness<FakeLandingDb>;
  let publicApi: ContractHarness<PublicProjectionReader>;
  let announcementChair: Member;
  let announcementStaff: Member;
  let landingChair: Member;

  beforeAll(async () => {
    announcement = await buildAnnouncementHarness();
    landing = await buildLandingHarness();
    publicApi = await buildPublicHarness();
    announcementChair = makeMember({ baseRole: "chair" });
    announcementStaff = makeMember({ baseRole: "staff" });
    landingChair = makeMember({ baseRole: "chair" });
    announcement.db.members.push(announcementChair, announcementStaff);
    landing.db.members.push(landingChair);
  });

  afterAll(async () => {
    await Promise.all([announcement.app.close(), landing.app.close(), publicApi.app.close()]);
  });

  async function createAnnouncement(token: string, title: string): Promise<CreatedAnnouncementResponse> {
    const response = await request(announcement.app.getHttpServer() as never)
      .post(`/${API_PREFIX}/announcements`)
      .set("Authorization", `Bearer ${token}`)
      .send({ ...VALID_ANNOUNCEMENT, title })
      .expect(201);
    return response.body as CreatedAnnouncementResponse;
  }

  it("validates an announcement create success response against Nest-generated OpenAPI", async () => {
    const token = await issueToken(announcement.jwtService, announcementChair.id);
    const response = await request(announcement.app.getHttpServer() as never)
      .post(`/${API_PREFIX}/announcements`)
      .set("Authorization", `Bearer ${token}`)
      .send(VALID_ANNOUNCEMENT)
      .expect(201);

    assertResponseMatchesOpenApi(
      announcement.document,
      "/api/v1/announcements",
      "post",
      201,
      response.body,
    );
  });

  it("validates the announcement paginated list response against Nest-generated OpenAPI", async () => {
    const token = await issueToken(announcement.jwtService, announcementChair.id);
    const response = await request(announcement.app.getHttpServer() as never)
      .get(`/${API_PREFIX}/announcements?page=1&pageSize=10`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.meta).toEqual({ page: 1, pageSize: 10, total: 1 });
    assertResponseMatchesOpenApi(
      announcement.document,
      "/api/v1/announcements",
      "get",
      200,
      response.body,
    );
  });

  it("validates an illegal announcement list query as a declared 400 envelope", async () => {
    const token = await issueToken(announcement.jwtService, announcementChair.id);
    const response = await request(announcement.app.getHttpServer() as never)
      .get(`/${API_PREFIX}/announcements?page=0&pageSize=10`)
      .set("Authorization", `Bearer ${token}`)
      .expect(400);

    expect(response.body.error.code).toBe("VALIDATION_FAILED");
    assertResponseMatchesOpenApi(
      announcement.document,
      "/api/v1/announcements",
      "get",
      400,
      response.body,
    );
  });

  it("validates announcement detail against Nest-generated OpenAPI", async () => {
    const token = await issueToken(announcement.jwtService, announcementChair.id);
    const created = await createAnnouncement(token, "K-2 detail contract");
    const id = created.announcement.id as string;
    const response = await request(announcement.app.getHttpServer() as never)
      .get(`/${API_PREFIX}/announcements/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body).toMatchObject({
      announcement: { id },
      currentRevision: { announcementId: id, revisionNumber: 1 },
    });
    assertResponseMatchesOpenApi(
      announcement.document,
      "/api/v1/announcements/{id}",
      "get",
      200,
      response.body,
    );
  });

  it("validates announcement update and its new revision against Nest-generated OpenAPI", async () => {
    const token = await issueToken(announcement.jwtService, announcementChair.id);
    const created = await createAnnouncement(token, "K-2 update contract before");
    const id = created.announcement.id as string;
    const response = await request(announcement.app.getHttpServer() as never)
      .patch(`/${API_PREFIX}/announcements/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ ...VALID_ANNOUNCEMENT, expectedVersion: 1, title: "K-2 update contract after" })
      .expect(200);

    expect(response.body).toMatchObject({
      announcement: { id, currentRevisionNumber: 2, version: 2 },
      revision: { announcementId: id, revisionNumber: 2, title: "K-2 update contract after" },
    });
    assertResponseMatchesOpenApi(
      announcement.document,
      "/api/v1/announcements/{id}",
      "patch",
      200,
      response.body,
    );
  });

  it("validates announcement publication and frozen publication shape against Nest-generated OpenAPI", async () => {
    const token = await issueToken(announcement.jwtService, announcementChair.id);
    const created = await createAnnouncement(token, "K-2 publication contract");
    const id = created.announcement.id as string;
    const response = await request(announcement.app.getHttpServer() as never)
      .post(`/${API_PREFIX}/announcements/${id}/publications`)
      .set("Authorization", `Bearer ${token}`)
      .send({ deliveryMode: "BROADCAST" })
      .expect(201);

    expect(response.body).toMatchObject({
      announcement: { id, status: "PUBLISHED", publishedRevisionNumber: 1 },
      publication: { announcementId: id, sequence: 1, deliveryMode: "BROADCAST" },
    });
    expect(response.body.publication.recipientCount).toBeGreaterThan(0);
    assertResponseMatchesOpenApi(
      announcement.document,
      "/api/v1/announcements/{id}/publications",
      "post",
      201,
      response.body,
    );
  });

  it("validates announcement archive against Nest-generated OpenAPI", async () => {
    const token = await issueToken(announcement.jwtService, announcementChair.id);
    const created = await createAnnouncement(token, "K-2 archive contract");
    const id = created.announcement.id as string;
    const response = await request(announcement.app.getHttpServer() as never)
      .post(`/${API_PREFIX}/announcements/${id}/archive`)
      .set("Authorization", `Bearer ${token}`)
      .expect(201);

    expect(response.body).toMatchObject({ announcement: { id, status: "ARCHIVED" } });
    assertResponseMatchesOpenApi(
      announcement.document,
      "/api/v1/announcements/{id}/archive",
      "post",
      201,
      response.body,
    );
  });

  it("validates an announcement forbidden envelope against Nest-generated OpenAPI", async () => {
    const token = await issueToken(announcement.jwtService, announcementStaff.id);
    const response = await request(announcement.app.getHttpServer() as never)
      .post(`/${API_PREFIX}/announcements`)
      .set("Authorization", `Bearer ${token}`)
      .send(VALID_ANNOUNCEMENT)
      .expect(403);

    expect(response.body.error.code).toBe("FORBIDDEN_ROLE");
    assertResponseMatchesOpenApi(
      announcement.document,
      "/api/v1/announcements",
      "post",
      403,
      response.body,
    );
  });

  it("validates an announcement business-error envelope against Nest-generated OpenAPI", async () => {
    const token = await issueToken(announcement.jwtService, announcementChair.id);
    const response = await request(announcement.app.getHttpServer() as never)
      .post(`/${API_PREFIX}/announcements`)
      .set("Authorization", `Bearer ${token}`)
      .send({ ...VALID_ANNOUNCEMENT, title: "" })
      .expect(400);

    expect(response.body.error.code).toBe("VALIDATION_FAILED");
    assertResponseMatchesOpenApi(
      announcement.document,
      "/api/v1/announcements",
      "post",
      400,
      response.body,
    );
  });

  it("validates a landing success response against Nest-generated OpenAPI", async () => {
    const token = await issueToken(landing.jwtService, landingChair.id);
    const response = await request(landing.app.getHttpServer() as never)
      .patch(`/${API_PREFIX}/landing`)
      .set("Authorization", `Bearer ${token}`)
      .send(VALID_LANDING)
      .expect(200);

    assertResponseMatchesOpenApi(landing.document, "/api/v1/landing", "patch", 200, response.body);
  });

  it("validates a landing get response against Nest-generated OpenAPI", async () => {
    const token = await issueToken(landing.jwtService, landingChair.id);
    const response = await request(landing.app.getHttpServer() as never)
      .get(`/${API_PREFIX}/landing`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    assertResponseMatchesOpenApi(landing.document, "/api/v1/landing", "get", 200, response.body);
  });

  it("validates landing publish and its non-null published revision against Nest-generated OpenAPI", async () => {
    const token = await issueToken(landing.jwtService, landingChair.id);
    const draft = await request(landing.app.getHttpServer() as never)
      .patch(`/${API_PREFIX}/landing`)
      .set("Authorization", `Bearer ${token}`)
      .send({ ...VALID_LANDING, hero: { ...VALID_LANDING.hero, title: "K-2 publish contract" } })
      .expect(200);
    const response = await request(landing.app.getHttpServer() as never)
      .post(`/${API_PREFIX}/landing/publish`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body).toMatchObject({
      content: { publishedRevisionId: draft.body.revision.id },
      publishedRevision: { id: draft.body.revision.id, heroTitle: "K-2 publish contract" },
    });
    assertResponseMatchesOpenApi(
      landing.document,
      "/api/v1/landing/publish",
      "post",
      200,
      response.body,
    );
  });

  it("declares the proven landing PATCH missing-asset behavior as 400, not impossible 404", async () => {
    const token = await issueToken(landing.jwtService, landingChair.id);
    const response = await request(landing.app.getHttpServer() as never)
      .patch(`/${API_PREFIX}/landing`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        ...VALID_LANDING,
        hero: { ...VALID_LANDING.hero, heroAssetId: MISSING_HERO_ASSET_ID },
      })
      .expect(400);

    expect(response.body.error.code).toBe("HERO_ASSET_NOT_FOUND");
    assertResponseMatchesOpenApi(landing.document, "/api/v1/landing", "patch", 400, response.body);
    expect(landing.document.paths["/api/v1/landing"]?.patch?.responses["404"]).toBeUndefined();
  });

  it("validates an unauthenticated envelope against Nest-generated OpenAPI", async () => {
    const response = await request(landing.app.getHttpServer() as never)
      .get(`/${API_PREFIX}/landing`)
      .expect(401);

    expect(response.body.error.code).toBe("UNAUTHENTICATED");
    assertResponseMatchesOpenApi(landing.document, "/api/v1/landing", "get", 401, response.body);
  });

  it("validates public landing against Nest-generated OpenAPI", async () => {
    const response = await request(publicApi.app.getHttpServer() as never)
      .get(`/${API_PREFIX}/public/landing`)
      .expect(200);
    assertResponseMatchesOpenApi(publicApi.document, "/api/v1/public/landing", "get", 200, response.body);
  });

  it("validates public announcement list against Nest-generated OpenAPI", async () => {
    const response = await request(publicApi.app.getHttpServer() as never)
      .get(`/${API_PREFIX}/public/announcements?page=1&pageSize=20`)
      .expect(200);
    assertResponseMatchesOpenApi(publicApi.document, "/api/v1/public/announcements", "get", 200, response.body);
  });

  it("validates public announcement detail against Nest-generated OpenAPI", async () => {
    const response = await request(publicApi.app.getHttpServer() as never)
      .get(`/${API_PREFIX}/public/announcements/11111111-1111-4111-8111-111111111111`)
      .expect(200);
    assertResponseMatchesOpenApi(publicApi.document, "/api/v1/public/announcements/{id}", "get", 200, response.body);
  });

  it("validates public works against Nest-generated OpenAPI", async () => {
    const response = await request(publicApi.app.getHttpServer() as never)
      .get(`/${API_PREFIX}/public/works`)
      .expect(200);
    assertResponseMatchesOpenApi(publicApi.document, "/api/v1/public/works", "get", 200, response.body);
  });
});
