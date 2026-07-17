import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { DataSource } from "typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import type { INestApplication } from "@nestjs/common";

import { ALL_ENTITIES } from "../src/entities";
import { PUBLIC_PROJECTION_READER, PUBLIC_REDIS_CLIENT } from "../src/modules/public/public.constants";
import { PublicController } from "../src/modules/public/public.controller";
import { PublicRateLimiter } from "../src/modules/public/public-rate-limiter.service";
import { TypeOrmPublicProjectionReader } from "../src/modules/public/public-query.reader";
import { PublicService } from "../src/modules/public/public.service";
// G57：`PublicService` 现注入真实 `FilesService` 读取作品封面字节——本文件是
// PUB-1 唯一的"真实 PostgreSQL + 真实 SQL WHERE 条件"回归套件（见文件头
// G40 注释），封面的可见性判定同样必须在这里用真 SQL 证明，不能只在
// `public.spec.ts` 的脚本化 mock reader 里证明。`FilesService` 依赖的五个
// 仓储直接绑定同一个真实 `dataSource`（同 `TypeOrmPublicProjectionReader`
// 一致的真库接入方式），不额外起一个 Nest TypeOrmModule 连接池。
import { FilesService } from "../src/modules/files/files.service";
import { Member } from "../src/modules/org/entities/member.entity";
import { RoleAssignment } from "../src/modules/org/entities/role-assignment.entity";
import { UploadedFile } from "../src/modules/files/entities/uploaded-file.entity";
import { BorrowRecord } from "../src/modules/equipment/entities/borrow-record.entity";
import { TimetableSubmission } from "../src/modules/org/timetable/entities/timetable-submission.entity";
import { validPngBuffer } from "../src/modules/files/test-support/sample-files";
// G62：landing hero 图公开投放的真实 SQL WHERE 回归套件——同 G57 作品封面
// 一致的设计动机（见上方 G40/G57 注释），种子直接写死
// `SINGLETON_LANDING_CONTENT_ID`（landing 单例固定主键，与服务层
// `getOrCreateContent()` 用的同一常量），不重新发明该值。
import { SINGLETON_LANDING_CONTENT_ID } from "../src/modules/landing/entities/landing-content.entity";

// G40（docs/14 台账）— 修复 AUDIT-PUB1.md 问题 #1：public.spec.ts 的 hidden-data
// 断言（原 07/08/14 号用例）只驱动内存 mock `PublicTestReader`，其过滤逻辑写死在
// 测试文件自身，从未真正调用 `TypeOrmPublicProjectionReader` 的生产 SQL。审计亲手
// 做的 mutation（去掉 SQL WHERE 里的 status/publicVisible 条件）在 mock 层
// 26/26 仍全绿，但真实 DB + 真实 boot 服务器上会完整泄漏隐藏公告全文——这是一处
// 回归测试覆盖盲区，而非生产代码缺陷（生产 SQL 本身已经真机验证过是对的）。
//
// 本文件用真实 PostgreSQL（每次运行建一个隔离数据库、跑全部迁移）+ 真实
// `TypeOrmPublicProjectionReader` 组装 Nest 测试应用，取代 public.spec.ts 里的
// mock reader，让 SQL WHERE 子句本身进入 CI 回归保护范围。
//
// 【mutation 自证说明，交付文档已在 FIX-G40.md 逐句登记，此处仅点出】：
// 若有人删掉 `public-query.reader.ts` 里 `getAnnouncement()`/`listAnnouncements()`
// SQL 的 `status='PUBLISHED' AND publicVisible=true` 条件，本文件第 04 条
// （"published=false 或 publicVisible=false 的 Project 从 works 列表消失"对应的
// announcement 姊妹场景已被 07/08 条覆盖）与第 07/08 条（hidden 公告 404 + 列表
// 排除）必红：404 会变成 200 并在响应体里完整吐出 hidden 标题/正文。

function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const raw = readFileSync(resolve(__dirname, "../../../../../mediahub/.env"), "utf8");
  const line = raw
    .split(/\r?\n/u)
    .find((candidate) => candidate.trimStart().startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL is required for the real PostgreSQL suite");
  return line.slice(line.indexOf("=") + 1).trim().replace(/^(['"])(.*)\1$/u, "$2");
}

function quoteDatabase(database: string): string {
  if (!/^public_projection_[0-9a-f]+$/u.test(database)) {
    throw new Error("Unsafe test database name");
  }
  return `"${database}"`;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

async function buildApp(dataSource: DataSource): Promise<INestApplication> {
  const redis = new RedisMock();
  await redis.flushall();
  const moduleRef = await Test.createTestingModule({
    controllers: [PublicController],
    providers: [
      PublicService,
      PublicRateLimiter,
      TypeOrmPublicProjectionReader,
      { provide: PUBLIC_PROJECTION_READER, useExisting: TypeOrmPublicProjectionReader },
      { provide: PUBLIC_REDIS_CLIENT, useValue: redis },
      { provide: DataSource, useValue: dataSource },
      // G57：真实 `FilesService`，五个依赖仓储直接绑定同一个真实 `dataSource`
      // （见文件头导入处注释）。
      FilesService,
      { provide: getRepositoryToken(Member), useFactory: () => dataSource.getRepository(Member) },
      {
        provide: getRepositoryToken(RoleAssignment),
        useFactory: () => dataSource.getRepository(RoleAssignment),
      },
      {
        provide: getRepositoryToken(UploadedFile),
        useFactory: () => dataSource.getRepository(UploadedFile),
      },
      {
        provide: getRepositoryToken(BorrowRecord),
        useFactory: () => dataSource.getRepository(BorrowRecord),
      },
      {
        provide: getRepositoryToken(TimetableSubmission),
        useFactory: () => dataSource.getRepository(TimetableSubmission),
      },
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix("api/v1");
  app.set("trust proxy", true);
  app.enableCors({ origin: ["https://public.example"], credentials: true });
  await app.init();
  return app;
}

describe("Public projection reader (real PostgreSQL)", () => {
  jest.setTimeout(60_000);

  let admin: DataSource;
  let dataSource: DataSource;
  let database: string;
  let app: INestApplication;
  // G57：独立临时磁盘目录，测试互不干扰、结束后清理（同
  // `../src/modules/files/files.spec.ts` 一致处理手法）。
  let uploadDir: string;

  beforeAll(async () => {
    uploadDir = mkdtempSync(join(tmpdir(), "mediahub-g57-cover-test-"));
    process.env.UPLOAD_DIR = uploadDir;
    database = `public_projection_${randomUUID().replaceAll("-", "")}`;
    admin = new DataSource({
      type: "postgres",
      url: databaseUrl(),
      entities: [],
      synchronize: false,
      logging: false,
    });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${quoteDatabase(database)}`);
    dataSource = new DataSource({
      type: "postgres",
      url: databaseUrlFor(databaseUrl(), database),
      entities: [...ALL_ENTITIES],
      migrations: [resolve(__dirname, "../src/migrations/*.{ts,js}")],
      migrationsTableName: "typeorm_migrations",
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();
    await dataSource.runMigrations({ transaction: "each" });
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
    if (admin?.isInitialized) {
      await admin.query(
        `SELECT pg_terminate_backend("pid")
         FROM "pg_stat_activity"
         WHERE "datname" = $1 AND "pid" <> pg_backend_pid()`,
        [database],
      );
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabase(database)}`);
      await admin.destroy();
    }
    rmSync(uploadDir, { recursive: true, force: true });
    delete process.env.UPLOAD_DIR;
  });

  beforeEach(async () => {
    app = await buildApp(dataSource);
  });

  afterEach(async () => {
    await app.close();
    await dataSource.query(
      `TRUNCATE "announcement_publications", "announcement_revisions", "announcements",
        "projects", "landing_contents", "landing_revisions", "uploaded_files", "members" CASCADE`,
    );
  });

  async function seedMember(): Promise<string> {
    const memberId = randomUUID();
    const digits = memberId.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
    await dataSource.query(
      `INSERT INTO "members" (
        "id", "name", "studentId", "grade", "phone", "email", "department",
        "baseRole", "status", "authProvider"
      ) VALUES ($1, 'PUB Author', $2, '2026', $3, 'author@example.test',
        'photo', 'chair', 'active', 'feishu_oauth')`,
      [memberId, `student-${memberId}`, `1${digits}`],
    );
    return memberId;
  }

  async function seedAnnouncement(options: {
    id?: string;
    status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
    publicVisible: boolean;
    hasPublished: boolean;
    title: string;
    bodyMarkdown: string;
    createdByMemberId: string;
    publishedAt?: Date;
  }): Promise<string> {
    const id = options.id ?? randomUUID();
    const revisionNumber = 1;
    await dataSource.query(
      `INSERT INTO "announcements" (
        "id", "status", "currentRevisionNumber", "publishedRevisionNumber",
        "publicVisible", "createdByMemberId", "version"
      ) VALUES ($1, $2, $3, $4, $5, $6, 1)`,
      [
        id,
        options.status,
        revisionNumber,
        options.hasPublished ? revisionNumber : null,
        options.publicVisible,
        options.createdByMemberId,
      ],
    );
    const revisionId = randomUUID();
    await dataSource.query(
      `INSERT INTO "announcement_revisions" (
        "id", "announcementId", "revisionNumber", "title", "bodyMarkdown",
        "audienceKind", "audienceValues", "createdByMemberId"
      ) VALUES ($1, $2, $3, $4, $5, 'PUBLIC', '[]'::jsonb, $6)`,
      [revisionId, id, revisionNumber, options.title, options.bodyMarkdown, options.createdByMemberId],
    );
    if (options.hasPublished) {
      await dataSource.query(
        `INSERT INTO "announcement_publications" (
          "id", "announcementId", "revisionId", "sequence", "deliveryMode",
          "recipientCount", "publishedByMemberId", "publishedAt"
        ) VALUES ($1, $2, $3, 1, 'BROADCAST', 0, $4, $5)`,
        [
          randomUUID(),
          id,
          revisionId,
          options.createdByMemberId,
          options.publishedAt ?? new Date(),
        ],
      );
    }
    return id;
  }

  async function seedProject(options: {
    id?: string;
    published: boolean;
    publicVisible: boolean;
    name: string;
    goal: string;
    coverAssetId?: string | null;
  }): Promise<string> {
    const id = options.id ?? randomUUID();
    await dataSource.query(
      `INSERT INTO "projects" (
        "id", "name", "goal", "department", "startAt", "endAt", "status",
        "published", "publicVisible", "coverAssetId"
      ) VALUES ($1, $2, $3, 'photo', '2026-07-01', '2026-07-31', 'active', $4, $5, $6)`,
      [
        id,
        options.name,
        options.goal,
        options.published,
        options.publicVisible,
        options.coverAssetId ?? null,
      ],
    );
    return id;
  }

  // G57：真实上传文件——落一行 `uploaded_files` 记录 + 真实写盘字节（`UPLOAD_DIR`
  // 指向 `beforeAll` 建的临时目录），供 `FilesService.readForTrustedPublicServing()`
  // 真实读盘验证。
  async function seedUploadedFile(uploaderMemberId: string): Promise<string> {
    const id = randomUUID();
    const content = validPngBuffer();
    writeFileSync(join(uploadDir, id), content);
    await dataSource.query(
      `INSERT INTO "uploaded_files" (
        "id", "objectKey", "originalName", "mimeType", "sizeBytes", "uploaderMemberId"
      ) VALUES ($1, $2, 'cover.png', 'image/png', $3, $4)`,
      [id, id, content.length, uploaderMemberId],
    );
    return id;
  }

  // G62：真实 landing revision/content 种子——`landing_revisions` 无 DB 默认
  // 值的必填列（同实体文件字段一一对应）均给固定占位文案，测试关心的只有
  // `heroAssetId`/`revisionNumber`/`heroTitle`（后者用于断言 published 内容
  // 确实来自被 publish 的那一行，而不是意外读到了 draft）。
  async function seedLandingRevision(options: {
    createdByMemberId: string;
    revisionNumber: number;
    heroAssetId?: string | null;
    heroTitle?: string;
  }): Promise<string> {
    const id = randomUUID();
    await dataSource.query(
      `INSERT INTO "landing_revisions" (
        "id", "landingContentId", "revisionNumber",
        "heroEyebrow", "heroTitle", "heroSubtitle", "heroPrimaryCtaLabel", "heroPrimaryCtaHref", "heroAssetId",
        "recruitmentEnabled", "recruitmentTitle", "recruitmentBody", "recruitmentCtaLabel", "recruitmentCtaHref",
        "announcementSectionEnabled", "announcementSectionHeading", "announcementSectionMaxItems",
        "featuredWorksSectionEnabled", "featuredWorksSectionHeading", "featuredWorksSectionMaxItems",
        "footerContactText", "footerLinks", "createdByMemberId"
      ) VALUES (
        $1, $2, $3,
        'Eyebrow', $4, 'Hero Subtitle', 'CTA', '/about', $5,
        false, '', '', '', '/',
        false, '', 1,
        false, '', 1,
        '', '[]'::jsonb, $6
      )`,
      [
        id,
        SINGLETON_LANDING_CONTENT_ID,
        options.revisionNumber,
        options.heroTitle ?? "Hero Title",
        options.heroAssetId ?? null,
        options.createdByMemberId,
      ],
    );
    return id;
  }

  async function seedLandingContent(options: {
    draftRevisionId: string;
    publishedRevisionId: string | null;
  }): Promise<void> {
    await dataSource.query(
      `INSERT INTO "landing_contents" ("id", "draftRevisionId", "publishedRevisionId")
       VALUES ($1, $2, $3)`,
      [SINGLETON_LANDING_CONTENT_ID, options.draftRevisionId, options.publishedRevisionId],
    );
  }

  it("01 excludes a PUBLISHED-but-publicVisible=false announcement from the real SQL list", async () => {
    const memberId = await seedMember();
    const visibleId = await seedAnnouncement({
      status: "PUBLISHED",
      publicVisible: true,
      hasPublished: true,
      title: "Visible Announcement",
      bodyMarkdown: "Visible body",
      createdByMemberId: memberId,
    });
    await seedAnnouncement({
      status: "PUBLISHED",
      publicVisible: false,
      hasPublished: true,
      title: "HIDDEN Secret Announcement",
      bodyMarkdown: "HIDDEN body should never leak",
      createdByMemberId: memberId,
    });

    const res = await request(app.getHttpServer()).get("/api/v1/public/announcements").expect(200);
    expect(res.body.data.map((item: { id: string }) => item.id)).toEqual([visibleId]);
    expect(JSON.stringify(res.body)).not.toContain("HIDDEN");
  });

  it("02 returns 404 (not the leaked record) when fetching a PUBLISHED-but-publicVisible=false announcement by id", async () => {
    const memberId = await seedMember();
    const hiddenId = await seedAnnouncement({
      status: "PUBLISHED",
      publicVisible: false,
      hasPublished: true,
      title: "HIDDEN Secret Announcement",
      bodyMarkdown: "HIDDEN body should never leak",
      createdByMemberId: memberId,
    });

    const res = await request(app.getHttpServer())
      .get(`/api/v1/public/announcements/${hiddenId}`)
      .expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
    expect(JSON.stringify(res.body)).not.toContain("HIDDEN");
  });

  it("03 excludes published=false projects from the real SQL works list", async () => {
    const visibleId = await seedProject({
      published: true,
      publicVisible: true,
      name: "Visible Project",
      goal: "Visible goal",
    });
    await seedProject({
      published: false,
      publicVisible: true,
      name: "HIDDEN Draft Project",
      goal: "HIDDEN Secret internal goal",
    });

    const res = await request(app.getHttpServer()).get("/api/v1/public/works").expect(200);
    expect(res.body.data.map((item: { id: string }) => item.id)).toEqual([visibleId]);
    expect(JSON.stringify(res.body)).not.toContain("HIDDEN");
  });

  it("04 excludes publicVisible=false projects from the real SQL works list", async () => {
    const visibleId = await seedProject({
      published: true,
      publicVisible: true,
      name: "Visible Project",
      goal: "Visible goal",
    });
    await seedProject({
      published: true,
      publicVisible: false,
      name: "HIDDEN Project",
      goal: "HIDDEN Secret internal goal",
    });

    const res = await request(app.getHttpServer()).get("/api/v1/public/works").expect(200);
    expect(res.body.data.map((item: { id: string }) => item.id)).toEqual([visibleId]);
    expect(JSON.stringify(res.body)).not.toContain("HIDDEN");
  });

  it("05 returns the announcement with exact whitelisted fields and correct values when both conditions are satisfied", async () => {
    const memberId = await seedMember();
    const publishedAt = new Date("2026-07-10T08:00:00.000Z");
    const eventStart = new Date("2026-07-11T09:00:00.000Z");
    const eventEnd = new Date("2026-07-11T11:00:00.000Z");
    const id = randomUUID();
    await dataSource.query(
      `INSERT INTO "announcements" (
        "id", "status", "currentRevisionNumber", "publishedRevisionNumber",
        "publicVisible", "createdByMemberId", "version"
      ) VALUES ($1, 'PUBLISHED', 1, 1, true, $2, 1)`,
      [id, memberId],
    );
    const revisionId = randomUUID();
    await dataSource.query(
      `INSERT INTO "announcement_revisions" (
        "id", "announcementId", "revisionNumber", "title", "bodyMarkdown",
        "audienceKind", "audienceValues", "eventStartAt", "eventEndAt", "createdByMemberId"
      ) VALUES ($1, $2, 1, 'Public Title', 'Public body markdown', 'PUBLIC', '[]'::jsonb, $3, $4, $5)`,
      [revisionId, id, eventStart, eventEnd, memberId],
    );
    await dataSource.query(
      `INSERT INTO "announcement_publications" (
        "id", "announcementId", "revisionId", "sequence", "deliveryMode",
        "recipientCount", "publishedByMemberId", "publishedAt"
      ) VALUES ($1, $2, $3, 1, 'BROADCAST', 0, $4, $5)`,
      [randomUUID(), id, revisionId, memberId, publishedAt],
    );

    const res = await request(app.getHttpServer())
      .get(`/api/v1/public/announcements/${id}`)
      .expect(200);
    expect(Object.keys(res.body.data).sort()).toEqual(
      ["id", "title", "bodyMarkdown", "eventStartAt", "eventEndAt", "publishedAt"].sort(),
    );
    expect(res.body.data).toEqual({
      id,
      title: "Public Title",
      bodyMarkdown: "Public body markdown",
      eventStartAt: eventStart.toISOString(),
      eventEndAt: eventEnd.toISOString(),
      publishedAt: publishedAt.toISOString(),
    });
    expect(JSON.stringify(res.body)).not.toMatch(/memberId|audience|recipient|createdByMemberId|publishedByMemberId/);
  });

  it("06 returns the work with exact whitelisted fields and correct values when both conditions are satisfied", async () => {
    const id = randomUUID();
    await dataSource.query(
      `INSERT INTO "projects" (
        "id", "name", "goal", "department", "startAt", "endAt", "status",
        "published", "publicVisible"
      ) VALUES ($1, 'Public Project', 'Public goal text', 'video', '2026-08-01', '2026-08-15', 'active', true, true)`,
      [id],
    );
    // `startAt`/`endAt` are PostgreSQL `date` columns; the `pg` driver parses
    // them as local-midnight `Date` objects, and the reader's `dateOnly()`
    // calls `.toISOString().slice(0, 10)` on that value — so the expected
    // string must round-trip through the same local-timezone `Date`
    // construction as the reader does, not assume the input literal survives
    // unchanged (it would only coincidentally match on a UTC-timezone host).
    const rows = (await dataSource.query(`SELECT "startAt", "endAt" FROM "projects" WHERE "id" = $1`, [
      id,
    ])) as Array<{ startAt: Date; endAt: Date }>;
    const expectedStartAt = rows[0].startAt.toISOString().slice(0, 10);
    const expectedEndAt = rows[0].endAt.toISOString().slice(0, 10);

    const res = await request(app.getHttpServer()).get("/api/v1/public/works").expect(200);
    expect(res.body.data).toHaveLength(1);
    expect(Object.keys(res.body.data[0]).sort()).toEqual(
      ["id", "name", "goal", "department", "startAt", "endAt", "coverImageUrl"].sort(),
    );
    expect(res.body.data[0]).toEqual({
      id,
      name: "Public Project",
      goal: "Public goal text",
      department: "video",
      startAt: expectedStartAt,
      endAt: expectedEndAt,
      coverImageUrl: null,
    });
  });

  it("07 excludes DRAFT and ARCHIVED announcements from the real SQL list and counts only visible rows in meta.total", async () => {
    const memberId = await seedMember();
    const visibleId = await seedAnnouncement({
      status: "PUBLISHED",
      publicVisible: true,
      hasPublished: true,
      title: "Visible Announcement",
      bodyMarkdown: "Visible body",
      createdByMemberId: memberId,
    });
    await seedAnnouncement({
      status: "DRAFT",
      publicVisible: true,
      hasPublished: false,
      title: "DRAFT Announcement",
      bodyMarkdown: "Draft body",
      createdByMemberId: memberId,
    });
    await seedAnnouncement({
      status: "ARCHIVED",
      publicVisible: true,
      hasPublished: true,
      title: "ARCHIVED Announcement",
      bodyMarkdown: "Archived body",
      createdByMemberId: memberId,
    });

    const res = await request(app.getHttpServer()).get("/api/v1/public/announcements").expect(200);
    expect(res.body.data.map((item: { id: string }) => item.id)).toEqual([visibleId]);
    expect(res.body.meta.total).toBe(1);
  });

  it("08 counts meta.total for works from the real SQL, excluding unpublished/hidden rows", async () => {
    await seedProject({
      published: true,
      publicVisible: true,
      name: "Visible Project A",
      goal: "goal A",
    });
    await seedProject({
      published: true,
      publicVisible: true,
      name: "Visible Project B",
      goal: "goal B",
    });
    await seedProject({
      published: false,
      publicVisible: true,
      name: "Draft Project",
      goal: "goal C",
    });
    await seedProject({
      published: true,
      publicVisible: false,
      name: "Hidden Project",
      goal: "goal D",
    });

    const res = await request(app.getHttpServer()).get("/api/v1/public/works").expect(200);
    expect(res.body.meta.total).toBe(2);
    expect(res.body.data).toHaveLength(2);
  });

  // =========================================================================
  // G57：作品封面（landing 作品墙"作品封面/片子截帧"）。
  //
  // mutation 自证说明（交付文档 DELIVERY-WORKS-COVER.md 逐句登记，此处仅点
  // 出）：若有人删掉 `public-query.reader.ts` `getWorkCoverFileId()` SQL 的
  // `published = true AND publicVisible = true` 条件，本文件第 11/12 条
  // （未公开作品的封面必须 404，不得真返回图片字节）必红：会从 404 变成 200
  // 并真的把隐藏作品的封面字节吐给匿名访客。
  // =========================================================================

  it("09 returns coverImageUrl pointing at the real cover route, and that route serves the exact uploaded bytes", async () => {
    const memberId = await seedMember();
    const coverFileId = await seedUploadedFile(memberId);
    const id = await seedProject({
      published: true,
      publicVisible: true,
      name: "Project With Cover",
      goal: "goal",
      coverAssetId: coverFileId,
    });

    const listRes = await request(app.getHttpServer()).get("/api/v1/public/works").expect(200);
    expect(listRes.body.data).toEqual([
      expect.objectContaining({ id, coverImageUrl: `/api/v1/public/works/${id}/cover` }),
    ]);

    const coverRes = await request(app.getHttpServer())
      .get(`/api/v1/public/works/${id}/cover`)
      .expect(200);
    expect(coverRes.headers["content-type"]).toMatch(/^image\/png/);
    expect(Buffer.from(coverRes.body).equals(validPngBuffer())).toBe(true);
  });

  it("10 returns coverImageUrl null and 404s the cover route when the work has no cover set", async () => {
    const id = await seedProject({
      published: true,
      publicVisible: true,
      name: "Project Without Cover",
      goal: "goal",
    });

    const listRes = await request(app.getHttpServer()).get("/api/v1/public/works").expect(200);
    expect(listRes.body.data[0].coverImageUrl).toBeNull();

    const coverRes = await request(app.getHttpServer())
      .get(`/api/v1/public/works/${id}/cover`)
      .expect(404);
    expect(coverRes.body.error.code).toBe("NOT_FOUND");
  });

  it("11 [SECURITY] never serves the cover bytes for a published=false project, even though coverAssetId is set (real SQL WHERE, real disk read)", async () => {
    const memberId = await seedMember();
    const coverFileId = await seedUploadedFile(memberId);
    const id = await seedProject({
      published: false,
      publicVisible: true,
      name: "HIDDEN Draft Project",
      goal: "HIDDEN goal",
      coverAssetId: coverFileId,
    });

    const res = await request(app.getHttpServer())
      .get(`/api/v1/public/works/${id}/cover`)
      .expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("12 [SECURITY] never serves the cover bytes for a publicVisible=false project, even though coverAssetId is set (real SQL WHERE, real disk read)", async () => {
    const memberId = await seedMember();
    const coverFileId = await seedUploadedFile(memberId);
    const id = await seedProject({
      published: true,
      publicVisible: false,
      name: "HIDDEN Project",
      goal: "HIDDEN goal",
      coverAssetId: coverFileId,
    });

    const res = await request(app.getHttpServer())
      .get(`/api/v1/public/works/${id}/cover`)
      .expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("13 returns 404 for the cover route on a nonexistent work id", async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/public/works/${randomUUID()}/cover`)
      .expect(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  // =========================================================================
  // G62：landing hero 背景图（landing 宣传页主视觉）。
  //
  // mutation 自证说明（交付文档 DELIVERY-LANDING-HERO.md 逐句登记，此处仅点
  // 出）：若有人删掉 `public-query.reader.ts` `getLandingHeroFileId()` SQL 的
  // `c."publishedRevisionId" IS NOT NULL`（改成直接读
  // `c."draftRevisionId"`，或去掉该 WHERE 条件退化成"随便捞一行"），本文件
  // 第 35/36 条（草稿 hero 图必须 404，不得真返回图片字节）必红：会从 404
  // 变成 200 并真的把还未发布的草稿 hero 图字节吐给匿名访客。
  // =========================================================================

  it("34 returns heroImageUrl pointing at the real hero route, and that route serves the exact uploaded bytes, when the published revision has a hero image", async () => {
    const memberId = await seedMember();
    const heroFileId = await seedUploadedFile(memberId);
    const publishedRevisionId = await seedLandingRevision({
      createdByMemberId: memberId,
      revisionNumber: 1,
      heroAssetId: heroFileId,
      heroTitle: "Published Hero",
    });
    await seedLandingContent({ draftRevisionId: publishedRevisionId, publishedRevisionId });

    const landingRes = await request(app.getHttpServer()).get("/api/v1/public/landing").expect(200);
    expect(landingRes.body.data.hero.heroImageUrl).toBe("/api/v1/public/landing/hero");

    const heroRes = await request(app.getHttpServer()).get("/api/v1/public/landing/hero").expect(200);
    expect(heroRes.headers["content-type"]).toMatch(/^image\/png/);
    expect(Buffer.from(heroRes.body).equals(validPngBuffer())).toBe(true);
  });

  it("35 [SECURITY] 404s both /public/landing and /public/landing/hero when landing has never been published, even though the (only) draft revision has a real uploaded hero image", async () => {
    const memberId = await seedMember();
    const heroFileId = await seedUploadedFile(memberId);
    const draftRevisionId = await seedLandingRevision({
      createdByMemberId: memberId,
      revisionNumber: 1,
      heroAssetId: heroFileId,
      heroTitle: "HIDDEN Unpublished Draft Hero",
    });
    await seedLandingContent({ draftRevisionId, publishedRevisionId: null });

    const landingRes = await request(app.getHttpServer()).get("/api/v1/public/landing").expect(404);
    expect(landingRes.body.error.code).toBe("NOT_FOUND");
    expect(JSON.stringify(landingRes.body)).not.toContain("HIDDEN");

    const heroRes = await request(app.getHttpServer()).get("/api/v1/public/landing/hero").expect(404);
    expect(heroRes.body.error.code).toBe("NOT_FOUND");
  });

  it("36 [SECURITY] never leaks the draft's unpublished hero image bytes: published revision has no image, a newer unpublished draft revision has a real uploaded image (real SQL WHERE, real disk read)", async () => {
    const memberId = await seedMember();
    const heroFileId = await seedUploadedFile(memberId);
    const publishedRevisionId = await seedLandingRevision({
      createdByMemberId: memberId,
      revisionNumber: 1,
      heroAssetId: null,
      heroTitle: "Published Hero Without Image",
    });
    const draftRevisionId = await seedLandingRevision({
      createdByMemberId: memberId,
      revisionNumber: 2,
      heroAssetId: heroFileId,
      heroTitle: "HIDDEN Draft Hero With Unpublished Image",
    });
    await seedLandingContent({ draftRevisionId, publishedRevisionId });

    const landingRes = await request(app.getHttpServer()).get("/api/v1/public/landing").expect(200);
    expect(landingRes.body.data.hero.heroImageUrl).toBeNull();
    expect(landingRes.body.data.hero.title).toBe("Published Hero Without Image");
    expect(JSON.stringify(landingRes.body)).not.toContain("HIDDEN");

    const heroRes = await request(app.getHttpServer()).get("/api/v1/public/landing/hero").expect(404);
    expect(heroRes.body.error.code).toBe("NOT_FOUND");
  });

  it("37 returns heroImageUrl null and 404s the hero route when the published revision has no hero image and there is no draft image either", async () => {
    const memberId = await seedMember();
    const publishedRevisionId = await seedLandingRevision({
      createdByMemberId: memberId,
      revisionNumber: 1,
      heroAssetId: null,
    });
    await seedLandingContent({ draftRevisionId: publishedRevisionId, publishedRevisionId });

    const landingRes = await request(app.getHttpServer()).get("/api/v1/public/landing").expect(200);
    expect(landingRes.body.data.hero.heroImageUrl).toBeNull();

    const heroRes = await request(app.getHttpServer()).get("/api/v1/public/landing/hero").expect(404);
    expect(heroRes.body.error.code).toBe("NOT_FOUND");
  });
});
