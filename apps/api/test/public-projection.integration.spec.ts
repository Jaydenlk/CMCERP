import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";

import { ALL_ENTITIES } from "../src/entities";
import { PUBLIC_PROJECTION_READER, PUBLIC_REDIS_CLIENT } from "../src/modules/public/public.constants";
import { PublicController } from "../src/modules/public/public.controller";
import { PublicRateLimiter } from "../src/modules/public/public-rate-limiter.service";
import { TypeOrmPublicProjectionReader } from "../src/modules/public/public-query.reader";
import { PublicService } from "../src/modules/public/public.service";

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

  beforeAll(async () => {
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
  });

  beforeEach(async () => {
    app = await buildApp(dataSource);
  });

  afterEach(async () => {
    await app.close();
    await dataSource.query(
      `TRUNCATE "announcement_publications", "announcement_revisions", "announcements",
        "projects", "members" CASCADE`,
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
  }): Promise<string> {
    const id = options.id ?? randomUUID();
    await dataSource.query(
      `INSERT INTO "projects" (
        "id", "name", "goal", "department", "startAt", "endAt", "status",
        "published", "publicVisible"
      ) VALUES ($1, $2, $3, 'photo', '2026-07-01', '2026-07-31', 'active', $4, $5)`,
      [id, options.name, options.goal, options.published, options.publicVisible],
    );
    return id;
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
      ["id", "name", "goal", "department", "startAt", "endAt"].sort(),
    );
    expect(res.body.data[0]).toEqual({
      id,
      name: "Public Project",
      goal: "Public goal text",
      department: "video",
      startAt: expectedStartAt,
      endAt: expectedEndAt,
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
});
