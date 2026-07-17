export const PUBLIC_PROJECTION_READER = Symbol("PUBLIC_PROJECTION_READER");
export const PUBLIC_REDIS_CLIENT = Symbol("PUBLIC_REDIS_CLIENT");

export interface LandingPublicProjection {
  hero: {
    eyebrow: string;
    title: string;
    subtitle: string;
    primaryCtaLabel: string;
    primaryCtaHref: string;
  };
  recruitment: {
    enabled: boolean;
    title: string;
    body: string;
    ctaLabel: string;
    ctaHref: string;
    startsAt: string | null;
    endsAt: string | null;
  };
  announcementSection: { enabled: boolean; heading: string; maxItems: number };
  featuredWorksSection: { enabled: boolean; heading: string; maxItems: number };
  footer: { contactText: string; links: Array<{ label: string; href: string }> };
}

export interface AnnouncementPublicProjection {
  id: string;
  title: string;
  bodyMarkdown: string;
  eventStartAt: string | null;
  eventEndAt: string | null;
  publishedAt: string;
}

export interface WorkPublicProjection {
  id: string;
  name: string;
  goal: string | null;
  department: "photo" | "video" | "joint";
  startAt: string;
  endAt: string;
  /**
   * G57：作品封面（landing 作品墙"作品封面/片子截帧"）匿名可读 URL；无封面
   * 时为 `null`（前端按空态处理，不得渲染破图）。指向本模块新增的
   * `GET /public/works/:id/cover`，不是 `GET /files/:id`（后者恒需 JWT，
   * 匿名 landing 访客拿不到 token，见 `../files/files.controller.ts`）。
   */
  coverImageUrl: string | null;
}

export interface PublicProjectionReader {
  getLanding(): Promise<LandingPublicProjection | null>;
  listAnnouncements(
    page: number,
    pageSize: number,
  ): Promise<{ data: AnnouncementPublicProjection[]; total: number }>;
  getAnnouncement(id: string): Promise<AnnouncementPublicProjection | null>;
  listWorks(page: number, pageSize: number): Promise<{ data: WorkPublicProjection[]; total: number }>;
  /**
   * G57：`GET /public/works/:id/cover` 的可见性判定——仅当作品满足 D2 既有
   * 双条件（`published=true AND publicVisible=true`，与 `listWorks()` 同一
   * 规则，不新造）且已设置封面时返回 `uploaded_files.id`；否则返回
   * `null`（作品不存在/未公开/无封面三种情况统一返回 `null`，调用方统一
   * 404，不区分，防止侧信道探测哪个条件不满足）。
   */
  getWorkCoverFileId(workId: string): Promise<string | null>;
}

export const PUBLIC_CACHE_CONTROL = "public, max-age=60, must-revalidate";
export const PUBLIC_RATE_LIMIT = 60;
