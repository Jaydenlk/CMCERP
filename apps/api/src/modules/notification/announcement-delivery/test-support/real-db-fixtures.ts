// 真实 Postgres 测试夹具 — ANN-2 卡§11 崩溃重扫/并发结算等用例要求"真实
// 并发调用"/"真实进程重启场景"，不接受用 mock 假装验证过并发或崩溃（卡文
// 第 16 节 STOP 条件第 10 条）。本文件提供最小化的真实行创建/清理工具，
// 直连 `DATABASE_URL` 指向的开发库（唯一实体注册源 `ALL_ENTITIES` 已含
// ANN-1/ANN-2 全部表，迁移 `1783370000000-announcement-delivery` 已在该库
// 执行）。所有由本文件创建的行都带 `TEST_MARKER` 前缀，测试结束统一清理，
// 不影响该库既有数据。
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "../../../../entities";

export const TEST_MARKER = "ann2-core-spec";

let sharedDataSource: DataSource | undefined;

export async function getTestDataSource(): Promise<DataSource> {
  if (sharedDataSource?.isInitialized) return sharedDataSource;
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "ANN-2 real-PG spec 需要 DATABASE_URL：跑测试前用 `node --env-file=<repo>/.env` 注入（不得复制 .env 文件）",
    );
  }
  sharedDataSource = new DataSource({
    type: "postgres",
    url: databaseUrl,
    entities: [...ALL_ENTITIES],
    synchronize: false,
    logging: false,
  });
  await sharedDataSource.initialize();
  return sharedDataSource;
}

export async function closeTestDataSource(): Promise<void> {
  if (sharedDataSource?.isInitialized) {
    await sharedDataSource.destroy();
  }
  sharedDataSource = undefined;
}

export interface TestMemberFixture {
  readonly id: string;
  readonly name: string;
}

export interface TestPublicationFixture {
  readonly announcementId: string;
  readonly revisionId: string;
  readonly publicationId: string;
  readonly publishedAt: Date;
  readonly title: string;
  readonly bodyMarkdown: string;
}

export interface TestRecipientFixture {
  readonly recipientId: string;
  readonly memberId: string;
}

/** 创建一个测试专用 Member（studentId/phone 带随机后缀防唯一约束冲突）。 */
export async function createTestMember(
  dataSource: DataSource,
  overrides: Partial<{ name: string }> = {},
): Promise<TestMemberFixture> {
  const suffix = randomUUID().slice(0, 8);
  const id = randomUUID();
  await dataSource.query(
    `INSERT INTO "members" (
       "id", "name", "studentId", "grade", "phone", "department", "baseRole", "status", "authProvider"
     ) VALUES ($1::uuid, $2, $3, '2026', $4, 'photo', 'staff', 'active', 'invite_code')`,
    [id, overrides.name ?? `${TEST_MARKER}-member-${suffix}`, `${TEST_MARKER}-sid-${suffix}`, `1380000${suffix.slice(0, 4)}`],
  );
  return { id, name: overrides.name ?? `${TEST_MARKER}-member-${suffix}` };
}

/** 为 Member 建一条飞书绑定。 */
export async function createFeishuBinding(dataSource: DataSource, memberId: string): Promise<void> {
  const suffix = randomUUID().slice(0, 12);
  await dataSource.query(
    `INSERT INTO "im_account_bindings" ("id", "memberId", "imChannel", "imUserId", "isPrimary")
     VALUES ($1::uuid, $2::uuid, 'feishu', $3, true)`,
    [randomUUID(), memberId, `${TEST_MARKER}-imuser-${suffix}`],
  );
}

export async function deleteFeishuBinding(dataSource: DataSource, memberId: string): Promise<void> {
  await dataSource.query(
    `DELETE FROM "im_account_bindings" WHERE "memberId" = $1::uuid AND "imChannel" = 'feishu'`,
    [memberId],
  );
}

/** 创建 Announcement→Revision→Publication 三件套（发布快照，模拟 ANN-1 createPublication() 产出）。 */
export async function createTestPublication(
  dataSource: DataSource,
  publisherId: string,
  overrides: Partial<{ title: string; bodyMarkdown: string; publishedAt: Date }> = {},
): Promise<TestPublicationFixture> {
  const suffix = randomUUID().slice(0, 8);
  const announcementId = randomUUID();
  const revisionId = randomUUID();
  const publicationId = randomUUID();
  const title = overrides.title ?? `${TEST_MARKER}-title-${suffix}`;
  const bodyMarkdown = overrides.bodyMarkdown ?? `${TEST_MARKER}-body-${suffix}`;
  const publishedAt = overrides.publishedAt ?? new Date();

  await dataSource.query(
    `INSERT INTO "announcements" (
       "id", "status", "currentRevisionNumber", "publishedRevisionNumber", "publicVisible", "createdByMemberId", "version"
     ) VALUES ($1::uuid, 'PUBLISHED', 1, 1, false, $2::uuid, 1)`,
    [announcementId, publisherId],
  );
  await dataSource.query(
    `INSERT INTO "announcement_revisions" (
       "id", "announcementId", "revisionNumber", "title", "bodyMarkdown", "audienceKind", "audienceValues", "createdByMemberId"
     ) VALUES ($1::uuid, $2::uuid, 1, $3, $4, 'ALL_MEMBERS', '[]'::jsonb, $5::uuid)`,
    [revisionId, announcementId, title, bodyMarkdown, publisherId],
  );
  await dataSource.query(
    `INSERT INTO "announcement_publications" (
       "id", "announcementId", "revisionId", "sequence", "deliveryMode", "recipientCount", "publishedByMemberId", "publishedAt"
     ) VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 'BROADCAST', 0, $4::uuid, $5::timestamptz)`,
    [publicationId, announcementId, revisionId, publisherId, publishedAt],
  );

  return { announcementId, revisionId, publicationId, publishedAt, title, bodyMarkdown };
}

/** 创建一条 PENDING AnnouncementRecipient 行。 */
export async function createTestRecipient(
  dataSource: DataSource,
  publicationId: string,
  memberId: string,
): Promise<TestRecipientFixture> {
  const recipientId = randomUUID();
  await dataSource.query(
    `INSERT INTO "announcement_recipients" ("id", "publicationId", "memberId", "status")
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'PENDING')`,
    [recipientId, publicationId, memberId],
  );
  return { recipientId, memberId };
}

export async function getRecipientStatus(dataSource: DataSource, recipientId: string): Promise<string> {
  const rows: unknown = await dataSource.query(
    `SELECT "status" FROM "announcement_recipients" WHERE "id" = $1::uuid`,
    [recipientId],
  );
  const list = Array.isArray(rows) ? rows : [];
  if (list.length !== 1) throw new Error(`Recipient not found: ${recipientId}`);
  return String((list[0] as Record<string, unknown>).status);
}

export async function getAttempt(
  dataSource: DataSource,
  recipientId: string,
  channel: "FEISHU" | "IN_APP",
): Promise<Record<string, unknown> | null> {
  const rows: unknown = await dataSource.query(
    `SELECT * FROM "announcement_delivery_attempts" WHERE "announcementRecipientId" = $1::uuid AND "channel" = $2`,
    [recipientId, channel],
  );
  const list = Array.isArray(rows) ? rows : [];
  return list.length === 1 ? (list[0] as Record<string, unknown>) : null;
}

/** 清理本文件创建的全部测试数据（按 FK 依赖逆序，TEST_MARKER 前缀标识）。 */
export async function cleanupTestData(dataSource: DataSource): Promise<void> {
  await dataSource.query(
    `DELETE FROM "announcement_in_app_notifications"
     WHERE "announcementRecipientId" IN (
       SELECT "recipient"."id" FROM "announcement_recipients" AS "recipient"
       INNER JOIN "announcement_publications" AS "publication" ON "publication"."id" = "recipient"."publicationId"
       INNER JOIN "announcements" AS "announcement" ON "announcement"."id" = "publication"."announcementId"
       INNER JOIN "announcement_revisions" AS "revision" ON "revision"."announcementId" = "announcement"."id"
       WHERE "revision"."title" LIKE $1
     )`,
    [`${TEST_MARKER}-%`],
  );
  await dataSource.query(
    `DELETE FROM "announcement_delivery_attempts"
     WHERE "announcementRecipientId" IN (
       SELECT "recipient"."id" FROM "announcement_recipients" AS "recipient"
       INNER JOIN "announcement_publications" AS "publication" ON "publication"."id" = "recipient"."publicationId"
       INNER JOIN "announcements" AS "announcement" ON "announcement"."id" = "publication"."announcementId"
       INNER JOIN "announcement_revisions" AS "revision" ON "revision"."announcementId" = "announcement"."id"
       WHERE "revision"."title" LIKE $1
     )`,
    [`${TEST_MARKER}-%`],
  );
  await dataSource.query(
    `DELETE FROM "announcement_recipients"
     WHERE "publicationId" IN (
       SELECT "publication"."id" FROM "announcement_publications" AS "publication"
       INNER JOIN "announcement_revisions" AS "revision"
         ON "revision"."id" = "publication"."revisionId"
       WHERE "revision"."title" LIKE $1
     )`,
    [`${TEST_MARKER}-%`],
  );
  await dataSource.query(
    `DELETE FROM "announcement_publications"
     WHERE "revisionId" IN (SELECT "id" FROM "announcement_revisions" WHERE "title" LIKE $1)`,
    [`${TEST_MARKER}-%`],
  );
  const staleAnnouncementRows: unknown = await dataSource.query(
    `SELECT DISTINCT "announcementId" AS "id" FROM "announcement_revisions" WHERE "title" LIKE $1`,
    [`${TEST_MARKER}-%`],
  );
  const staleAnnouncementIds = (Array.isArray(staleAnnouncementRows) ? staleAnnouncementRows : []).map(
    (row) => (row as Record<string, unknown>).id,
  );
  await dataSource.query(`DELETE FROM "announcement_revisions" WHERE "title" LIKE $1`, [`${TEST_MARKER}-%`]);
  if (staleAnnouncementIds.length > 0) {
    await dataSource.query(`DELETE FROM "announcements" WHERE "id" = ANY($1::uuid[])`, [staleAnnouncementIds]);
  }
  await dataSource.query(`DELETE FROM "im_account_bindings" WHERE "imUserId" LIKE $1`, [`${TEST_MARKER}-%`]);
  await dataSource.query(`DELETE FROM "members" WHERE "name" LIKE $1`, [`${TEST_MARKER}-%`]);
}
