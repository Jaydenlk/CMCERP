export const PUBLIC_PROJECTION_READER = Symbol("PUBLIC_PROJECTION_READER");
export const PUBLIC_REDIS_CLIENT = Symbol("PUBLIC_REDIS_CLIENT");

export interface LandingPublicProjection {
  hero: {
    eyebrow: string;
    title: string;
    subtitle: string;
    primaryCtaLabel: string;
    primaryCtaHref: string;
    /**
     * G62：hero 背景图（landing 宣传页主视觉）匿名可读 URL；无图或图片未随
     * 当前 published revision 一并发布时为 `null`（前端按空态处理，不得
     * 渲染破图）。指向本模块新增的 `GET /public/landing/hero`，不是
     * `GET /files/:id`（后者恒需 JWT，匿名 landing 访客拿不到 token，同
     * `WorkPublicProjection.coverImageUrl` 一致处理手法，见下）。
     */
    heroImageUrl: string | null;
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
  /**
   * G62：`GET /public/landing/hero` 的可见性判定——与 `getLanding()` 同一
   * 条件（`landing_contents.publishedRevisionId IS NOT NULL`，即"取当前
   * 已发布 revision"，不新造规则）取该 revision 的 `heroAssetId`；未发布
   * 过、或已发布但该 revision 未设置 hero 图，均返回 `null`（调用方统一
   * 404，不区分——防止侧信道探测"landing 未发布"还是"已发布但无图"）。
   *
   * **安全关键**：landing 是单例草稿/发布两态（`LandingContent.
   * draftRevisionId` vs `publishedRevisionId`），主席可能已经在 `PATCH
   * /landing` 里给 draft revision 挂了 heroAssetId 但还没 `POST
   * /landing/publish`——本方法必须只读 `publishedRevisionId` 指向的行，
   * 绝不读 `draftRevisionId`，否则会把未发布的草稿图片匿名泄露出去。
   */
  getLandingHeroFileId(): Promise<string | null>;
}

export const PUBLIC_CACHE_CONTROL = "public, max-age=60, must-revalidate";
export const PUBLIC_RATE_LIMIT = 60;
