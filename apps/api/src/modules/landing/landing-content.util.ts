// landing 固定区块内容校验 — docs/17 §2 LAND-1 行 + 派工 prompt《硬约束》
// 逐字："禁自由 HTML/JS/CSS/iframe/任意脚本/任意远程图片 URL（含
// <script>/javascript: 直接 400）；图片只能选 C-4 uploaded_files 资产 id
// （heroAssetId 校验该 fileId 存在，不接受任意 URL）；href 只允许内部路径
// 或 https URL"。
//
// 设计沿用 `../announcement/announcement-content.util.ts` 同一分工：纯函数
// 校验、抛自定义 Error、服务层 catch 后转 HTTP 400 VALIDATION_FAILED，不在
// 本文件直接依赖 Nest/HttpException（便于脱离 HTTP 层单测）。
import { LandingFooterLink } from "./entities/landing-revision.entity";

export const LANDING_LIMITS = {
  heroEyebrowMax: 40,
  heroTitleMax: 60,
  heroSubtitleMax: 200,
  heroPrimaryCtaLabelMax: 20,
  recruitmentTitleMax: 60,
  recruitmentBodyMax: 500,
  recruitmentCtaLabelMax: 20,
  announcementSectionHeadingMax: 40,
  announcementSectionMaxItemsMin: 1,
  announcementSectionMaxItemsMax: 6,
  featuredWorksSectionHeadingMax: 40,
  featuredWorksSectionMaxItemsMin: 1,
  featuredWorksSectionMaxItemsMax: 12,
  footerContactTextMax: 120,
  footerLinksMax: 5,
  footerLinkLabelMax: 20,
} as const;

/** 原始 HTML 标签（`<tag ...>`/`</tag>`）检测，覆盖 script/img onerror/iframe 等常见 XSS 载体（同 announcement 模块）。 */
const HTML_TAG_PATTERN = /<\/?[a-zA-Z][^>]*>/;
/** `javascript:` URL scheme（大小写不敏感，允许前后空白）检测。 */
const JAVASCRIPT_URL_PATTERN = /javascript\s*:/i;
/** 任意非 `javascript:` 的其他危险 scheme（`data:`/`vbscript:`）一并拒绝——派工 prompt"禁自由...任意脚本"精神覆盖到位。 */
const DANGEROUS_URL_SCHEME_PATTERN = /^\s*(data|vbscript|file)\s*:/i;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class LandingContentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LandingContentValidationError";
  }
}

function fail(message: string): never {
  throw new LandingContentValidationError(message);
}

function assertNoRawHtmlOrScript(value: string, fieldLabel: string): void {
  if (HTML_TAG_PATTERN.test(value)) {
    fail(`${fieldLabel}不能包含原始 HTML 标签`);
  }
  if (JAVASCRIPT_URL_PATTERN.test(value)) {
    fail(`${fieldLabel}不能包含 javascript: 链接`);
  }
  if (DANGEROUS_URL_SCHEME_PATTERN.test(value)) {
    fail(`${fieldLabel}不能包含该链接协议`);
  }
}

function assertLength(value: string, max: number, fieldLabel: string): void {
  if (typeof value !== "string") fail(`${fieldLabel}必须是字符串`);
  if (value.length > max) fail(`${fieldLabel}最多 ${max} 个字符`);
}

/**
 * href 只允许"内部路径"（以 `/` 开头，不允许 `//`开头的协议相对 URL，防止
 * 伪装成内部路径实际跳外部站点）或"https URL"（`https://` 开头）。
 * 显式拒绝 `http://`（非 https）、`javascript:`、`data:` 等任意脚本/协议。
 */
export function assertHrefValid(href: string, fieldLabel: string): void {
  if (!href || typeof href !== "string" || href.trim().length === 0) {
    fail(`${fieldLabel}不能为空`);
  }
  assertNoRawHtmlOrScript(href, fieldLabel);

  const isInternalPath = href.startsWith("/") && !href.startsWith("//");
  const isHttpsUrl = /^https:\/\//i.test(href);
  if (!isInternalPath && !isHttpsUrl) {
    fail(`${fieldLabel}只能是内部路径（以 / 开头）或 https 链接`);
  }
}

export function assertHeroBlockValid(block: {
  eyebrow: string;
  title: string;
  subtitle: string;
  primaryCtaLabel: string;
  primaryCtaHref: string;
  heroAssetId: string | null;
}): void {
  assertLength(block.eyebrow, LANDING_LIMITS.heroEyebrowMax, "Hero.eyebrow");
  assertNoRawHtmlOrScript(block.eyebrow, "Hero.eyebrow");
  assertLength(block.title, LANDING_LIMITS.heroTitleMax, "Hero.title");
  assertNoRawHtmlOrScript(block.title, "Hero.title");
  assertLength(block.subtitle, LANDING_LIMITS.heroSubtitleMax, "Hero.subtitle");
  assertNoRawHtmlOrScript(block.subtitle, "Hero.subtitle");
  assertLength(block.primaryCtaLabel, LANDING_LIMITS.heroPrimaryCtaLabelMax, "Hero.primaryCtaLabel");
  assertNoRawHtmlOrScript(block.primaryCtaLabel, "Hero.primaryCtaLabel");
  assertHrefValid(block.primaryCtaHref, "Hero.primaryCtaHref");

  if (block.heroAssetId !== null) {
    if (typeof block.heroAssetId !== "string" || !UUID_PATTERN.test(block.heroAssetId)) {
      fail("Hero.heroAssetId 必须是合法的 uuid 或 null");
    }
  }
}

export function assertRecruitmentBlockValid(block: {
  enabled: boolean;
  title: string;
  body: string;
  ctaLabel: string;
  ctaHref: string;
  startsAt: Date | null;
  endsAt: Date | null;
}): void {
  assertLength(block.title, LANDING_LIMITS.recruitmentTitleMax, "Recruitment.title");
  assertNoRawHtmlOrScript(block.title, "Recruitment.title");
  assertLength(block.body, LANDING_LIMITS.recruitmentBodyMax, "Recruitment.body");
  assertNoRawHtmlOrScript(block.body, "Recruitment.body");
  assertLength(block.ctaLabel, LANDING_LIMITS.recruitmentCtaLabelMax, "Recruitment.ctaLabel");
  assertNoRawHtmlOrScript(block.ctaLabel, "Recruitment.ctaLabel");
  assertHrefValid(block.ctaHref, "Recruitment.ctaHref");

  if (block.startsAt && block.endsAt && block.endsAt.getTime() < block.startsAt.getTime()) {
    fail("Recruitment.endsAt 不能早于 startsAt");
  }
}

export function assertAnnouncementSectionBlockValid(block: {
  enabled: boolean;
  heading: string;
  maxItems: number;
}): void {
  assertLength(
    block.heading,
    LANDING_LIMITS.announcementSectionHeadingMax,
    "AnnouncementSection.heading",
  );
  assertNoRawHtmlOrScript(block.heading, "AnnouncementSection.heading");
  if (
    !Number.isInteger(block.maxItems) ||
    block.maxItems < LANDING_LIMITS.announcementSectionMaxItemsMin ||
    block.maxItems > LANDING_LIMITS.announcementSectionMaxItemsMax
  ) {
    fail(
      `AnnouncementSection.maxItems 必须是 ${LANDING_LIMITS.announcementSectionMaxItemsMin}..${LANDING_LIMITS.announcementSectionMaxItemsMax} 之间的整数`,
    );
  }
}

export function assertFeaturedWorksSectionBlockValid(block: {
  enabled: boolean;
  heading: string;
  maxItems: number;
}): void {
  assertLength(
    block.heading,
    LANDING_LIMITS.featuredWorksSectionHeadingMax,
    "FeaturedWorksSection.heading",
  );
  assertNoRawHtmlOrScript(block.heading, "FeaturedWorksSection.heading");
  if (
    !Number.isInteger(block.maxItems) ||
    block.maxItems < LANDING_LIMITS.featuredWorksSectionMaxItemsMin ||
    block.maxItems > LANDING_LIMITS.featuredWorksSectionMaxItemsMax
  ) {
    fail(
      `FeaturedWorksSection.maxItems 必须是 ${LANDING_LIMITS.featuredWorksSectionMaxItemsMin}..${LANDING_LIMITS.featuredWorksSectionMaxItemsMax} 之间的整数`,
    );
  }
}

export function assertFooterBlockValid(block: {
  contactText: string;
  links: LandingFooterLink[];
}): void {
  assertLength(block.contactText, LANDING_LIMITS.footerContactTextMax, "Footer.contactText");
  assertNoRawHtmlOrScript(block.contactText, "Footer.contactText");

  if (!Array.isArray(block.links)) {
    fail("Footer.links 必须是数组");
  }
  if (block.links.length > LANDING_LIMITS.footerLinksMax) {
    fail(`Footer.links 最多 ${LANDING_LIMITS.footerLinksMax} 个`);
  }
  for (const link of block.links) {
    if (!link || typeof link.label !== "string" || typeof link.href !== "string") {
      fail("Footer.links 每一项必须含 label 与 href");
    }
    assertLength(link.label, LANDING_LIMITS.footerLinkLabelMax, "Footer.links[].label");
    assertNoRawHtmlOrScript(link.label, "Footer.links[].label");
    assertHrefValid(link.href, "Footer.links[].href");
  }
}
