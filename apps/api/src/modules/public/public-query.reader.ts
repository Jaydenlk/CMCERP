import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
import type {
  AnnouncementPublicProjection,
  LandingPublicProjection,
  PublicProjectionReader,
  WorkPublicProjection,
} from "./public.constants";

type RawRow = Record<string, unknown>;

function dateTime(value: unknown): string | null {
  return value === null || value === undefined ? null : new Date(String(value)).toISOString();
}

function dateOnly(value: unknown): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value);
}

function requiredString(value: unknown): string {
  return String(value);
}

@Injectable()
export class TypeOrmPublicProjectionReader implements PublicProjectionReader {
  constructor(private readonly dataSource: DataSource) {}

  async getLanding(): Promise<LandingPublicProjection | null> {
    const rows = await this.dataSource.query(
      `SELECT r."heroEyebrow" AS "heroEyebrow", r."heroTitle" AS "heroTitle", r."heroSubtitle" AS "heroSubtitle", r."heroPrimaryCtaLabel" AS "heroPrimaryCtaLabel", r."heroPrimaryCtaHref" AS "heroPrimaryCtaHref", r."recruitmentEnabled" AS "recruitmentEnabled", r."recruitmentTitle" AS "recruitmentTitle", r."recruitmentBody" AS "recruitmentBody", r."recruitmentCtaLabel" AS "recruitmentCtaLabel", r."recruitmentCtaHref" AS "recruitmentCtaHref", r."recruitmentStartsAt" AS "recruitmentStartsAt", r."recruitmentEndsAt" AS "recruitmentEndsAt", r."announcementSectionEnabled" AS "announcementSectionEnabled", r."announcementSectionHeading" AS "announcementSectionHeading", r."announcementSectionMaxItems" AS "announcementSectionMaxItems", r."featuredWorksSectionEnabled" AS "featuredWorksSectionEnabled", r."featuredWorksSectionHeading" AS "featuredWorksSectionHeading", r."featuredWorksSectionMaxItems" AS "featuredWorksSectionMaxItems", r."footerContactText" AS "footerContactText", r."footerLinks" AS "footerLinks" FROM "landing_contents" c INNER JOIN "landing_revisions" r ON r."id" = c."publishedRevisionId" WHERE c."id" = $1 AND c."publishedRevisionId" IS NOT NULL`,
      ["00000000-0000-4000-8000-000000000001"],
    );
    const row = rows[0] as RawRow | undefined;
    if (!row) return null;
    return {
      hero: {
        eyebrow: requiredString(row.heroEyebrow),
        title: requiredString(row.heroTitle),
        subtitle: requiredString(row.heroSubtitle),
        primaryCtaLabel: requiredString(row.heroPrimaryCtaLabel),
        primaryCtaHref: requiredString(row.heroPrimaryCtaHref),
      },
      recruitment: {
        enabled: Boolean(row.recruitmentEnabled),
        title: requiredString(row.recruitmentTitle),
        body: requiredString(row.recruitmentBody),
        ctaLabel: requiredString(row.recruitmentCtaLabel),
        ctaHref: requiredString(row.recruitmentCtaHref),
        startsAt: dateTime(row.recruitmentStartsAt),
        endsAt: dateTime(row.recruitmentEndsAt),
      },
      announcementSection: {
        enabled: Boolean(row.announcementSectionEnabled),
        heading: requiredString(row.announcementSectionHeading),
        maxItems: Number(row.announcementSectionMaxItems),
      },
      featuredWorksSection: {
        enabled: Boolean(row.featuredWorksSectionEnabled),
        heading: requiredString(row.featuredWorksSectionHeading),
        maxItems: Number(row.featuredWorksSectionMaxItems),
      },
      footer: {
        contactText: requiredString(row.footerContactText),
        links: (row.footerLinks ?? []) as Array<{ label: string; href: string }>,
      },
    };
  }

  async listAnnouncements(page: number, pageSize: number) {
    const rows = (await this.dataSource.query(
      `SELECT a."id" AS "id", r."title" AS "title", r."bodyMarkdown" AS "bodyMarkdown", r."eventStartAt" AS "eventStartAt", r."eventEndAt" AS "eventEndAt", p."publishedAt" AS "publishedAt", COUNT(*) OVER() AS "totalCount" FROM "announcements" a INNER JOIN "announcement_revisions" r ON r."announcementId" = a."id" AND r."revisionNumber" = a."publishedRevisionNumber" INNER JOIN "announcement_publications" p ON p."announcementId" = a."id" AND p."revisionId" = r."id" WHERE a."status" = 'PUBLISHED' AND a."publicVisible" = true AND a."publishedRevisionNumber" IS NOT NULL ORDER BY p."publishedAt" DESC, a."id" DESC LIMIT $1 OFFSET $2`,
      [pageSize, (page - 1) * pageSize],
    )) as RawRow[];
    return {
      data: rows.map((row) => this.mapAnnouncement(row)),
      total: Number(rows[0]?.totalCount ?? 0),
    };
  }

  async getAnnouncement(id: string): Promise<AnnouncementPublicProjection | null> {
    const rows = (await this.dataSource.query(
      `SELECT a."id" AS "id", r."title" AS "title", r."bodyMarkdown" AS "bodyMarkdown", r."eventStartAt" AS "eventStartAt", r."eventEndAt" AS "eventEndAt", p."publishedAt" AS "publishedAt" FROM "announcements" a INNER JOIN "announcement_revisions" r ON r."announcementId" = a."id" AND r."revisionNumber" = a."publishedRevisionNumber" INNER JOIN "announcement_publications" p ON p."announcementId" = a."id" AND p."revisionId" = r."id" WHERE a."id" = $1 AND a."status" = 'PUBLISHED' AND a."publicVisible" = true AND a."publishedRevisionNumber" IS NOT NULL LIMIT 1`,
      [id],
    )) as RawRow[];
    return rows[0] ? this.mapAnnouncement(rows[0]) : null;
  }

  async listWorks(page: number, pageSize: number) {
    const rows = (await this.dataSource.query(
      `SELECT p."id" AS "id", p."name" AS "name", p."goal" AS "goal", p."department" AS "department", p."startAt" AS "startAt", p."endAt" AS "endAt", p."coverAssetId" AS "coverAssetId", COUNT(*) OVER() AS "totalCount" FROM "projects" p WHERE p."published" = true AND p."publicVisible" = true ORDER BY p."startAt" DESC, p."id" DESC LIMIT $1 OFFSET $2`,
      [pageSize, (page - 1) * pageSize],
    )) as RawRow[];
    return {
      data: rows.map((row) => ({
        id: requiredString(row.id),
        name: requiredString(row.name),
        goal: row.goal === null || row.goal === undefined ? null : String(row.goal),
        department: row.department as WorkPublicProjection["department"],
        startAt: dateOnly(row.startAt),
        endAt: dateOnly(row.endAt),
        coverImageUrl: row.coverAssetId ? `/api/v1/public/works/${requiredString(row.id)}/cover` : null,
      })),
      total: Number(rows[0]?.totalCount ?? 0),
    };
  }

  // G57：`GET /public/works/:id/cover` 的唯一可见性判定入口——与 `listWorks()`
  // 同一双条件（`published=true AND publicVisible=true`），只多按主键筛一行、
  // 只取 `coverAssetId`。找不到行（作品不存在/未公开）或该行 `coverAssetId`
  // 为空，均返回 `null`（调用方 `public.service.ts` 统一转 404，见
  // `./public.constants.ts` 接口注释）。
  async getWorkCoverFileId(workId: string): Promise<string | null> {
    const rows = (await this.dataSource.query(
      `SELECT p."coverAssetId" AS "coverAssetId" FROM "projects" p WHERE p."id" = $1 AND p."published" = true AND p."publicVisible" = true LIMIT 1`,
      [workId],
    )) as RawRow[];
    const coverAssetId = rows[0]?.coverAssetId;
    return coverAssetId ? requiredString(coverAssetId) : null;
  }

  private mapAnnouncement(row: RawRow): AnnouncementPublicProjection {
    return {
      id: requiredString(row.id),
      title: requiredString(row.title),
      bodyMarkdown: requiredString(row.bodyMarkdown),
      eventStartAt: dateTime(row.eventStartAt),
      eventEndAt: dateTime(row.eventEndAt),
      publishedAt: requiredString(dateTime(row.publishedAt)),
    };
  }
}
