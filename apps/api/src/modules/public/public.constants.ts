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
}

export interface PublicProjectionReader {
  getLanding(): Promise<LandingPublicProjection | null>;
  listAnnouncements(
    page: number,
    pageSize: number,
  ): Promise<{ data: AnnouncementPublicProjection[]; total: number }>;
  getAnnouncement(id: string): Promise<AnnouncementPublicProjection | null>;
  listWorks(page: number, pageSize: number): Promise<{ data: WorkPublicProjection[]; total: number }>;
}

export const PUBLIC_CACHE_CONTROL = "public, max-age=60, must-revalidate";
export const PUBLIC_RATE_LIMIT = 60;
