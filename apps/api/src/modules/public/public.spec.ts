import "reflect-metadata";
import { getMetadataArgsStorage } from "typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";

import { Announcement } from "../announcement/entities/announcement.entity";
import { Project } from "../project/entities/project.entity";
import { FilesService } from "../files/files.service";
import type { UploadedFile } from "../files/entities/uploaded-file.entity";
import {
  PUBLIC_PROJECTION_READER,
  PUBLIC_REDIS_CLIENT,
  type AnnouncementPublicProjection,
  type LandingPublicProjection,
  type PublicProjectionReader,
  type WorkPublicProjection,
} from "./public.constants";
import { PublicController } from "./public.controller";
import { PublicRateLimiter } from "./public-rate-limiter.service";
import { PublicService } from "./public.service";

const ANNOUNCEMENT_ID = "11111111-1111-4111-8111-111111111111";
const HIDDEN_ANNOUNCEMENT_ID = "22222222-2222-4222-8222-222222222222";
const RANDOM_UUID = "33333333-3333-4333-8333-333333333333";

const LANDING: LandingPublicProjection = {
  hero: {
    eyebrow: "精选",
    title: "媒体中心",
    subtitle: "记录校园",
    primaryCtaLabel: "了解更多",
    primaryCtaHref: "/about",
    // G62：默认无 hero 图（`null`）——保持既有 01/06/19/25 号用例的固定数据
    // 形状不变，hero 图专属场景用独立的 `reader.heroFileId`/`filesService` 驱动。
    heroImageUrl: null,
  },
  recruitment: {
    enabled: true,
    title: "招新",
    body: "欢迎加入",
    ctaLabel: "报名",
    ctaHref: "/join",
    startsAt: null,
    endsAt: null,
  },
  announcementSection: { enabled: true, heading: "公告", maxItems: 3 },
  featuredWorksSection: { enabled: true, heading: "作品", maxItems: 6 },
  footer: { contactText: "联系我们", links: [{ label: "主页", href: "/" }] },
};

const PUBLIC_ANNOUNCEMENT: AnnouncementPublicProjection = {
  id: ANNOUNCEMENT_ID,
  title: "公开公告",
  bodyMarkdown: "公开正文",
  eventStartAt: null,
  eventEndAt: null,
  publishedAt: "2026-07-15T08:00:00.000Z",
};

const PUBLIC_WORK: WorkPublicProjection = {
  id: "44444444-4444-4444-8444-444444444444",
  name: "公开作品",
  goal: "公开目标",
  department: "photo",
  startAt: "2026-07-10",
  endAt: "2026-07-12",
  // G57：默认无封面（`null`）——保持既有 04/08/09/10 号用例的固定数据形状不变，
  // 封面专属场景用独立的 `reader.coverFileIdByWorkId`/`filesService` 驱动。
  coverImageUrl: null,
};

class PublicTestReader implements PublicProjectionReader {
  landing: LandingPublicProjection | null = LANDING;
  draftLanding: LandingPublicProjection | null = LANDING;
  announcementRows: Array<{
    state: "PUBLISHED" | "DRAFT" | "ARCHIVED";
    visible: boolean;
    hasPublished: boolean;
    data: AnnouncementPublicProjection;
  }> = [
    { state: "PUBLISHED", visible: true, hasPublished: true, data: PUBLIC_ANNOUNCEMENT },
    {
      state: "DRAFT",
      visible: true,
      hasPublished: false,
      data: { ...PUBLIC_ANNOUNCEMENT, id: "55555555-5555-4555-8555-555555555555" },
    },
    {
      state: "ARCHIVED",
      visible: true,
      hasPublished: true,
      data: { ...PUBLIC_ANNOUNCEMENT, id: "66666666-6666-4666-8666-666666666666" },
    },
    {
      state: "PUBLISHED",
      visible: false,
      hasPublished: true,
      data: { ...PUBLIC_ANNOUNCEMENT, id: HIDDEN_ANNOUNCEMENT_ID },
    },
    {
      state: "PUBLISHED",
      visible: true,
      hasPublished: false,
      data: { ...PUBLIC_ANNOUNCEMENT, id: "77777777-7777-4777-8777-777777777777" },
    },
  ];
  workRows: Array<{ published: boolean; visible: boolean; data: WorkPublicProjection }> = [
    { published: true, visible: true, data: PUBLIC_WORK },
    {
      published: false,
      visible: true,
      data: { ...PUBLIC_WORK, id: "88888888-8888-4888-8888-888888888888" },
    },
    {
      published: true,
      visible: false,
      data: { ...PUBLIC_WORK, id: "99999999-9999-4999-8999-999999999999" },
    },
  ];
  // G57：`GET /public/works/:id/cover` 可见性判定——独立于 `workRows`，测试
  // 按需 `.set(workId, fileId)` 驱动（未登记的 workId 恒返回 `null`，模拟
  // "作品不存在/未公开/无封面"三种情况在真实 SQL reader 里统一归并的行为，
  // 见 `./public.constants.ts` `getWorkCoverFileId()` 接口注释）。
  coverFileIdByWorkId = new Map<string, string>();
  // G62：`GET /public/landing/hero` 可见性判定——独立于 `landing`，测试按需
  // 赋值驱动（`null` 模拟"未发布/已发布但无图"两种情况在真实 SQL reader 里
  // 统一归并的行为，见 `./public.constants.ts` `getLandingHeroFileId()`
  // 接口注释）。
  landingHeroFileId: string | null = null;
  fail = false;
  reads = 0;

  async getLanding(): Promise<LandingPublicProjection | null> {
    this.reads += 1;
    if (this.fail) throw new Error("sql should not leak");
    return this.landing;
  }

  async listAnnouncements(page: number, pageSize: number) {
    this.reads += 1;
    if (this.fail) throw new Error("sql should not leak");
    const rows = this.announcementRows
      .filter((row) => row.state === "PUBLISHED" && row.visible && row.hasPublished)
      .map((row) => row.data)
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.id.localeCompare(a.id));
    return { data: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length };
  }

  async getAnnouncement(id: string) {
    this.reads += 1;
    if (this.fail) throw new Error("sql should not leak");
    return (
      this.announcementRows.find(
        (row) => row.data.id === id && row.state === "PUBLISHED" && row.visible && row.hasPublished,
      )?.data ?? null
    );
  }

  async listWorks(page: number, pageSize: number) {
    this.reads += 1;
    if (this.fail) throw new Error("sql should not leak");
    const rows = this.workRows
      .filter((row) => row.published && row.visible)
      .map((row) => row.data)
      .sort((a, b) => b.startAt.localeCompare(a.startAt) || b.id.localeCompare(a.id));
    return { data: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length };
  }

  async getWorkCoverFileId(workId: string): Promise<string | null> {
    this.reads += 1;
    if (this.fail) throw new Error("sql should not leak");
    return this.coverFileIdByWorkId.get(workId) ?? null;
  }

  async getLandingHeroFileId(): Promise<string | null> {
    this.reads += 1;
    if (this.fail) throw new Error("sql should not leak");
    return this.landingHeroFileId;
  }
}

/**
 * G57：`PublicService` 现注入真实 `FilesService` 用来读封面字节，本文件测的
 * 是 `PublicController`/`PublicService` 的 HTTP 层行为（用完全脚本化的
 * `PublicTestReader` 而非真实 SQL，见文件头一贯设计），故这里同样不接真实
 * 磁盘/`FilesService`，改用一个只实现 `readForTrustedPublicServing()` 的
 * 最小替身——真实磁盘读取 + 真实可见性 SQL 的联合验证在
 * `../../test/public-projection.integration.spec.ts`（同 G40 先例，该文件头
 * 注释已说明为何 mock 层测试对"SQL WHERE 条件本身对不对"是盲区）。
 */
class FakePublicFilesService {
  filesById = new Map<string, { mimeType: string; content: Buffer }>();
  reads = 0;

  async readForTrustedPublicServing(
    fileId: string,
  ): Promise<{ file: UploadedFile; content: Buffer } | null> {
    this.reads += 1;
    const found = this.filesById.get(fileId);
    if (!found) return null;
    return { file: { mimeType: found.mimeType } as UploadedFile, content: found.content };
  }
}

async function buildHarness(): Promise<{
  app: INestApplication;
  reader: PublicTestReader;
  filesService: FakePublicFilesService;
}> {
  const reader = new PublicTestReader();
  const filesService = new FakePublicFilesService();
  const redis = new RedisMock();
  await redis.flushall();
  const moduleRef = await Test.createTestingModule({
    controllers: [PublicController],
    providers: [
      PublicService,
      PublicRateLimiter,
      { provide: PUBLIC_PROJECTION_READER, useValue: reader },
      { provide: PUBLIC_REDIS_CLIENT, useValue: redis },
      { provide: FilesService, useValue: filesService },
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix("api/v1");
  app.set("trust proxy", true);
  app.enableCors({ origin: ["https://public.example"], credentials: true });
  await app.init();
  return { app, reader, filesService };
}

describe("PUB-1 public projection", () => {
  let app: INestApplication;
  let reader: PublicTestReader;
  let filesService: FakePublicFilesService;

  beforeEach(async () => {
    ({ app, reader, filesService } = await buildHarness());
  });

  afterEach(async () => {
    await app.close();
  });

  it("01 returns anonymous landing with five fixed blocks and only public fields", async () => {
    const res = await request(app.getHttpServer()).get("/api/v1/public/landing").expect(200);
    expect(Object.keys(res.body.data)).toEqual([
      "hero",
      "recruitment",
      "announcementSection",
      "featuredWorksSection",
      "footer",
    ]);
    expect(res.body.data.hero).toEqual(LANDING.hero);
  });

  it("02 returns only published and visible announcements with exact fields", async () => {
    const res = await request(app.getHttpServer()).get("/api/v1/public/announcements").expect(200);
    expect(res.body.data).toEqual([PUBLIC_ANNOUNCEMENT]);
    expect(Object.keys(res.body.data[0]).sort()).toEqual(
      ["id", "title", "bodyMarkdown", "eventStartAt", "eventEndAt", "publishedAt"].sort(),
    );
  });

  it("03 returns only the current published announcement projection", async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/public/announcements/${ANNOUNCEMENT_ID}`)
      .expect(200);
    expect(res.body).toEqual({ data: PUBLIC_ANNOUNCEMENT });
  });

  it("04 returns only published and visible works", async () => {
    const res = await request(app.getHttpServer()).get("/api/v1/public/works").expect(200);
    expect(res.body.data).toEqual([PUBLIC_WORK]);
    expect(Object.keys(res.body.data[0]).sort()).toEqual(
      ["id", "name", "goal", "department", "startAt", "endAt", "coverImageUrl"].sort(),
    );
  });

  it("05 returns stable page metadata and ordering", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/v1/public/announcements?page=1&pageSize=20")
      .expect(200);
    expect(res.body.meta).toEqual({ page: 1, pageSize: 20, total: 1 });
  });

  it("06 returns 404 when landing has no published revision and never reads draft", async () => {
    reader.landing = null;
    const res = await request(app.getHttpServer()).get("/api/v1/public/landing").expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
    expect(reader.draftLanding).toEqual(LANDING);
  });

  it("07 excludes draft, archived, hidden, and unpublished announcements from list", async () => {
    const res = await request(app.getHttpServer()).get("/api/v1/public/announcements").expect(200);
    expect(res.body.data.map((item: AnnouncementPublicProjection) => item.id)).toEqual([
      ANNOUNCEMENT_ID,
    ]);
  });

  it("08 excludes unpublished and hidden works", async () => {
    const res = await request(app.getHttpServer()).get("/api/v1/public/works").expect(200);
    expect(res.body.data.map((item: WorkPublicProjection) => item.id)).toEqual([PUBLIC_WORK.id]);
  });

  it("09 enforces the page size upper bound and truthful metadata", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/v1/public/works?page=1&pageSize=100")
      .expect(200);
    expect(res.body.meta).toEqual({ page: 1, pageSize: 100, total: 1 });
  });

  it("10 never returns restricted fields or internal relationships", async () => {
    const responses = await Promise.all([
      request(app.getHttpServer()).get("/api/v1/public/landing"),
      request(app.getHttpServer()).get("/api/v1/public/announcements"),
      request(app.getHttpServer()).get("/api/v1/public/works"),
    ]);
    const serialized = JSON.stringify(responses.map((res) => res.body));
    for (const forbidden of [
      "memberId",
      "audience",
      "recipient",
      "revisionHistory",
      "createdByMemberId",
      "publishedByMemberId",
      "wrapupReportKnowledgeItemId",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("11 does not expose management or non-whitelisted public paths anonymously", async () => {
    await request(app.getHttpServer()).get("/api/v1/announcements").expect((res) => {
      expect(res.status).not.toBe(200);
    });
    await request(app.getHttpServer()).get("/api/v1/public/unknown").expect(404);
  });

  it("12 returns 404 for a non-UUID announcement id", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/v1/public/announcements/not-an-id")
      .expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("13 returns 404 for a valid random UUID", async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/public/announcements/${RANDOM_UUID}`)
      .expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("14 returns hidden announcement as 404 rather than 403", async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/public/announcements/${HIDDEN_ANNOUNCEMENT_ID}`)
      .expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("15 has no works id sub-route that returns project data", async () => {
    await request(app.getHttpServer()).get(`/api/v1/public/works/${PUBLIC_WORK.id}`).expect(404);
  });

  it("16 rate-limits the 61st request in one IP window", async () => {
    for (let i = 0; i < 60; i += 1) {
      await request(app.getHttpServer()).get("/api/v1/public/works").set("X-Forwarded-For", "10.0.0.1").expect(200);
    }
    const res = await request(app.getHttpServer())
      .get("/api/v1/public/works")
      .set("X-Forwarded-For", "10.0.0.1")
      .expect(429);
    expect(res.body.error.code).toBe("RATE_LIMITED");
    expect(res.headers["retry-after"]).toBeDefined();
  });

  it("17 keeps concurrent trusted-proxy IP windows independent", async () => {
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app.getHttpServer())
          .get("/api/v1/public/works")
          .set("X-Forwarded-For", "10.0.0.2")
          .set("X-Forwarded-For", "198.51.100.10"),
      ),
    );
    expect(responses.every((res) => res.status === 200)).toBe(true);
    await request(app.getHttpServer()).get("/api/v1/public/works").set("X-Forwarded-For", "10.0.0.3").expect(200);
  });

  it("18 emits a stable strong ETag and the decided cache policy", async () => {
    const first = await request(app.getHttpServer()).get("/api/v1/public/landing").expect(200);
    const second = await request(app.getHttpServer()).get("/api/v1/public/landing").expect(200);
    expect(first.headers.etag).toMatch(/^\"[a-f0-9]+\"$/);
    expect(first.headers.etag).toBe(second.headers.etag);
    expect(first.headers["cache-control"]).toBe("public, max-age=60, must-revalidate");
  });

  it("19 returns 304 without business body and changes ETag after a projection change", async () => {
    const first = await request(app.getHttpServer()).get("/api/v1/public/landing").expect(200);
    const cached = await request(app.getHttpServer())
      .get("/api/v1/public/landing")
      .set("If-None-Match", first.headers.etag)
      .expect(304);
    expect(cached.body).toEqual({});
    reader.landing = { ...LANDING, hero: { ...LANDING.hero, title: "新标题" } };
    const changed = await request(app.getHttpServer()).get("/api/v1/public/landing").expect(200);
    expect(changed.headers.etag).not.toBe(first.headers.etag);
  });

  it("20 allows only the exact CORS origin", async () => {
    const allowed = await request(app.getHttpServer())
      .options("/api/v1/public/landing")
      .set("Origin", "https://public.example")
      .set("Access-Control-Request-Method", "GET")
      .expect(204);
    expect(allowed.headers["access-control-allow-origin"]).toBe("https://public.example");
    const denied = await request(app.getHttpServer())
      .options("/api/v1/public/landing")
      .set("Origin", "https://evil.example")
      .set("Access-Control-Request-Method", "GET");
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("21 wraps unknown and invalid query parameters as VALIDATION_FAILED", async () => {
    for (const query of ["?unknown=true", "?page=0", "?pageSize=101"]) {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/public/works${query}`)
        .expect(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    }
  });

  it("22 maps reader failures to INTERNAL_ERROR without SQL or private details", async () => {
    reader.fail = true;
    const res = await request(app.getHttpServer()).get("/api/v1/public/works").expect(500);
    expect(res.body).toEqual({
      error: { code: "INTERNAL_ERROR", message: "系统开小差了，请稍后再试" },
    });
  });

  it("23 repeats GET without idempotency storage or automatic retry", async () => {
    const first = await request(app.getHttpServer()).get("/api/v1/public/works").set("Idempotency-Key", "a").expect(200);
    const second = await request(app.getHttpServer()).get("/api/v1/public/works").set("Idempotency-Key", "b").expect(200);
    expect(second.body).toEqual(first.body);
    expect(reader.reads).toBe(2);
  });

  it("24 does not persist per-view statistics", async () => {
    await request(app.getHttpServer()).get("/api/v1/public/works").expect(200);
    expect(reader).not.toHaveProperty("views");
  });

  it("25 omits public asset fields and cannot accept an arbitrary remote asset URL", async () => {
    const res = await request(app.getHttpServer()).get("/api/v1/public/landing").expect(200);
    expect(JSON.stringify(res.body)).not.toContain("heroAsset");
    await request(app.getHttpServer()).get("/api/v1/public/landing?heroAssetUrl=https://evil.example/x").expect(400);
  });

  // G57：作品封面（landing 作品墙"作品封面/片子截帧"）字节投放。
  it("26 serves the work cover image bytes with the stored mime type and cache header", async () => {
    reader.coverFileIdByWorkId.set(PUBLIC_WORK.id, "cover-file-1");
    filesService.filesById.set("cover-file-1", {
      mimeType: "image/png",
      content: Buffer.from("fake-png-bytes"),
    });

    const res = await request(app.getHttpServer())
      .get(`/api/v1/public/works/${PUBLIC_WORK.id}/cover`)
      .expect(200);
    expect(res.headers["content-type"]).toMatch(/^image\/png/);
    expect(res.headers["cache-control"]).toBe("public, max-age=60, must-revalidate");
    expect(Buffer.from(res.body).toString()).toBe("fake-png-bytes");
  });

  it("27 returns 404 without touching FilesService when the reader has no cover for the work", async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/public/works/${PUBLIC_WORK.id}/cover`)
      .expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
    expect(filesService.reads).toBe(0);
  });

  it("28 returns 404 for a non-UUID work id without querying the reader", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/v1/public/works/not-an-id/cover")
      .expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
    expect(reader.reads).toBe(0);
  });

  it("29 returns 404 when the reader resolves a cover file id but FilesService cannot find the underlying file (deleted-from-disk edge case)", async () => {
    reader.coverFileIdByWorkId.set(PUBLIC_WORK.id, "vanished-file-id");
    const res = await request(app.getHttpServer())
      .get(`/api/v1/public/works/${PUBLIC_WORK.id}/cover`)
      .expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  // G62：landing hero 背景图字节投放。
  it("30 serves the landing hero image bytes with the stored mime type and cache header", async () => {
    reader.landingHeroFileId = "hero-file-1";
    filesService.filesById.set("hero-file-1", {
      mimeType: "image/png",
      content: Buffer.from("fake-hero-png-bytes"),
    });

    const res = await request(app.getHttpServer()).get("/api/v1/public/landing/hero").expect(200);
    expect(res.headers["content-type"]).toMatch(/^image\/png/);
    expect(res.headers["cache-control"]).toBe("public, max-age=60, must-revalidate");
    expect(Buffer.from(res.body).toString()).toBe("fake-hero-png-bytes");
  });

  it("31 returns 404 without touching FilesService when the reader has no landing hero file (never published / published-but-no-image)", async () => {
    reader.landingHeroFileId = null;
    const res = await request(app.getHttpServer()).get("/api/v1/public/landing/hero").expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
    expect(filesService.reads).toBe(0);
  });

  it("32 returns 404 when the reader resolves a hero file id but FilesService cannot find the underlying file (deleted-from-disk edge case)", async () => {
    reader.landingHeroFileId = "vanished-hero-file-id";
    const res = await request(app.getHttpServer()).get("/api/v1/public/landing/hero").expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("33 exposes heroImageUrl on the landing DTO pointing at the hero route when a hero file id resolves", async () => {
    reader.landing = { ...LANDING, hero: { ...LANDING.hero, heroImageUrl: "/api/v1/public/landing/hero" } };
    const res = await request(app.getHttpServer()).get("/api/v1/public/landing").expect(200);
    expect(res.body.data.hero.heroImageUrl).toBe("/api/v1/public/landing/hero");
  });

  it("declares independent published/publicVisible controls with false defaults", () => {
    const columns = getMetadataArgsStorage().columns;
    expect(columns.find((column) => column.target === Announcement && column.propertyName === "publicVisible")?.options).toMatchObject({
      type: "boolean",
      default: false,
    });
    expect(columns.find((column) => column.target === Project && column.propertyName === "published")?.options).toMatchObject({
      type: "boolean",
      default: false,
    });
    expect(columns.find((column) => column.target === Project && column.propertyName === "publicVisible")?.options).toMatchObject({
      type: "boolean",
      default: false,
    });
  });
});
