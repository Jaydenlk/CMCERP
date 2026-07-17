// Landing 内容管理共享类型 —— G56（`docs\17-修缮与新功能任务卡集.md` G56
// 行："landing 内容管理：后端已建但 admin 无入口"）。
//
// 类型直接复用 `@mediahub/dto`（从 `apps/api/openapi.json` 生成，不手抄字段
// 列表——字段变化随 openapi 重新生成自动同步，避免手写类型与真实契约漂移，
// 同 `lib/bff-contracts/*` 现有先例的类型来源；本模块字段结构是纯数据形状
// 无枚举分支，不需要额外的运行时断言层）。
import type { components } from "@mediahub/dto";

export type LandingContentRecord = components["schemas"]["LandingContentRecordDto"];
export type LandingRevisionRecord = components["schemas"]["LandingRevisionRecordDto"];
export type LandingContentResponse = components["schemas"]["LandingContentResponseDto"];
export type UpdateLandingContentDto = components["schemas"]["UpdateLandingContentDto"];
export type LandingUpdateResponse = components["schemas"]["LandingUpdateResponseDto"];
export type LandingPublishResponse = components["schemas"]["LandingPublishResponseDto"];
export type HeroBlock = components["schemas"]["HeroBlockDto"];
export type RecruitmentBlock = components["schemas"]["RecruitmentBlockDto"];
export type AnnouncementSectionBlock = components["schemas"]["AnnouncementSectionBlockDto"];
export type FeaturedWorksSectionBlock = components["schemas"]["FeaturedWorksSectionBlockDto"];
export type FooterBlock = components["schemas"]["FooterBlockDto"];
export type FooterLink = components["schemas"]["FooterLinkDto"];

/**
 * 页面在 `GET /landing` 响应抵达前的占位表单值——逐字段对齐真实后端
 * `apps/api/src/modules/landing/landing.service.ts` `DEFAULT_INITIAL_CONTENT`
 * （单例首次创建时的初值：全部区块 `enabled=false`/空文案）。真正落库的初值
 * 由后端 `getOrCreateContent()` 决定，这里只是加载完成前的表单占位，加载后
 * 立刻被真实 draft/published 数据覆盖——不是编造数据，是复刻同一份"空白初值"
 * 常量在展示层的镜像。
 */
export const EMPTY_DRAFT: UpdateLandingContentDto = {
  hero: { eyebrow: "", title: "", subtitle: "", primaryCtaLabel: "", primaryCtaHref: "/", heroAssetId: null },
  recruitment: { enabled: false, title: "", body: "", ctaLabel: "", ctaHref: "/", startsAt: null, endsAt: null },
  announcementSection: { enabled: false, heading: "", maxItems: 1 },
  featuredWorksSection: { enabled: false, heading: "", maxItems: 1 },
  footer: { contactText: "", links: [] },
};

/**
 * `LandingRevisionRecordDto`（扁平字段命名，DB 行形状，`GET /landing` 的
 * draft/published 都是这个形状）→ `UpdateLandingContentDto`（嵌套区块形状，
 * `PATCH /landing` 请求体形状，表单也用这个形状管理 state）。字段一一对应
 * 后端 `landing.service.ts#toRevisionRow()` 的反方向映射，命名对齐、无新增
 * 无丢弃。
 */
export function revisionToDraft(revision: LandingRevisionRecord): UpdateLandingContentDto {
  return {
    hero: {
      eyebrow: revision.heroEyebrow,
      title: revision.heroTitle,
      subtitle: revision.heroSubtitle,
      primaryCtaLabel: revision.heroPrimaryCtaLabel,
      primaryCtaHref: revision.heroPrimaryCtaHref,
      heroAssetId: revision.heroAssetId,
    },
    recruitment: {
      enabled: revision.recruitmentEnabled,
      title: revision.recruitmentTitle,
      body: revision.recruitmentBody,
      ctaLabel: revision.recruitmentCtaLabel,
      ctaHref: revision.recruitmentCtaHref,
      startsAt: revision.recruitmentStartsAt,
      endsAt: revision.recruitmentEndsAt,
    },
    announcementSection: {
      enabled: revision.announcementSectionEnabled,
      heading: revision.announcementSectionHeading,
      maxItems: revision.announcementSectionMaxItems,
    },
    featuredWorksSection: {
      enabled: revision.featuredWorksSectionEnabled,
      heading: revision.featuredWorksSectionHeading,
      maxItems: revision.featuredWorksSectionMaxItems,
    },
    footer: {
      contactText: revision.footerContactText,
      links: revision.footerLinks.map((link) => ({ label: link.label, href: link.href })),
    },
  };
}

/**
 * 表单输入上限——逐值抄自 `apps/api/openapi.json` 对应 DTO 字段的
 * `maxLength`/`minimum`/`maximum` 声明（真实后端 `landing-content.util.ts`
 * `LANDING_LIMITS` 的运行时校验源头就是这些值；`openapi-typescript` 生成的
 * `@mediahub/dto` 类型只保留 TS 形状不保留这些数值注解，故这里从 openapi.json
 * 原样转抄，不是发明新约束）。前端仅用于 `maxLength`/`min`/`max` 属性与字数
 * 提示，真正的强制校验仍在后端，前端不做替代裁决。
 */
/** 同 `privacy-types.ts#formatDateTime` 同一份格式（各模块各自一份，不跨模块耦合）。 */
export function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export const LANDING_LIMITS = {
  heroEyebrowMax: 40,
  heroTitleMax: 60,
  heroSubtitleMax: 200,
  heroPrimaryCtaLabelMax: 20,
  hrefMax: 2048,
  recruitmentTitleMax: 60,
  recruitmentBodyMax: 500,
  recruitmentCtaLabelMax: 20,
  announcementHeadingMax: 40,
  announcementMaxItemsMin: 1,
  announcementMaxItemsMax: 6,
  featuredWorksHeadingMax: 40,
  featuredWorksMaxItemsMin: 1,
  featuredWorksMaxItemsMax: 12,
  footerContactTextMax: 120,
  footerLinksMax: 5,
  footerLinkLabelMax: 20,
} as const;
