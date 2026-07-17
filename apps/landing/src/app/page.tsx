// 首页 —— 波G 视觉收口，section 顺序/id 对齐设计基准
// 《landing 招新.dc.html》（旗舰原型，本卡主基准）：
// Hero(#home) → 部门(#depts) → 过渡语 → 作品墙(#works) → 活动(#events)
// → 宣言区(无 id) → 加入理由(#why) → [成员风采，设计稿无对应区块，既有内容
// 延续，见 `MemberHighlights.tsx` 头注释] → 招新(#join) → 页脚。
//
// 与设计稿的一处披露性差异：往期活动(#events)内额外并入"近期活动预告"
// （UPCOMING_EVENTS，设计稿没有该内容），放在 past 卡片下方、`#events`
// 区块内部，而不是像原实现那样单独放在末尾 CTA 之后——把内容留在末尾
// CTA 之后会分散设计稿"#join 是全页最后一个内容区块、结尾即决策点"的
// 收尾节奏（frontend-logic-design 判据：CTA 之后不应再出现内容稀释紧迫感）。
//
// 无需 "use client"：本页是 async Server Component，`#works` 预览区直接在
// 服务端 `fetchPublicWorks()`（见下方 `fetchWorksPreview()`），不依赖任何
// 客户端 hook；`SiteNav`/`VideoPlayTrigger` 等交互子组件各自声明自己的
// "use client" 边界。

import Link from "next/link";
import DepartmentsSection from "../components/DepartmentsSection";
import EventsSection from "../components/EventsSection";
import Hero from "../components/Hero";
import JoinReasons from "../components/JoinReasons";
import ManifestoSection from "../components/ManifestoSection";
import MemberHighlights from "../components/MemberHighlights";
import RecruitmentCta from "../components/RecruitmentCta";
import SiteFooter from "../components/SiteFooter";
import SiteNav from "../components/SiteNav";
import {
  EVENTS_INTRO,
  JOIN_SECTION,
  PAST_EVENTS,
  TRANSITION_LINE,
  UPCOMING_EVENTS,
  UPCOMING_EVENTS_INTRO,
  WORKS_INTRO,
} from "../lib/site-content";
import { fetchPublicWorks, resolveWorkCoverUrl } from "../lib/public-works-api";
import type { WorkPreviewOverride } from "../lib/works-preview-types";
import WorksWall, { WORKS_WALL_SLOT_COUNT } from "../components/WorksWall";
import styles from "./page.module.css";

// B-LANDING 接线：`#works` 首页预览区真实数据源，`GET /public/works`
// （PUB-1 D2，`docs/17a`）。只取够填满 `GRID_SLOTS` 的条数
// （`WORKS_WALL_SLOT_COUNT`）；拉取失败（后端不可达/超时）时诚实退回
// `undefined`——`WorksWall` 在缺省 `items` 时渲染整墙结构占位，不假装有数据
// （反屎山铁律：网络失败不等于"没有作品"，但页面不能因此崩溃或空白，退回
// 诚实占位是唯一正确选择）。
async function fetchWorksPreview(): Promise<WorkPreviewOverride[] | undefined> {
  try {
    const result = await fetchPublicWorks({ pageSize: WORKS_WALL_SLOT_COUNT });
    return result.data.map((work) => ({
      id: work.id,
      title: work.name,
      coverImageUrl: resolveWorkCoverUrl(work.coverImageUrl),
    }));
  } catch {
    return undefined;
  }
}

export default async function HomePage(): Promise<React.ReactElement> {
  const worksPreview = await fetchWorksPreview();

  return (
    <>
      <SiteNav />
      <main>
        <Hero />
        <DepartmentsSection />

        <div className={styles.transition}>
          <p className={styles.transitionText}>
            {TRANSITION_LINE.lead}
            <span className={styles.transitionEmphasis}>{TRANSITION_LINE.emphasis}</span>
          </p>
          <svg className={styles.transitionArrow} width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 5v14M6 13l6 6 6-6" />
          </svg>
        </div>

        <section id="works" className={styles.works}>
          <div className={styles.worksInner}>
            <div className={styles.worksHeader}>
              <div>
                <p className={styles.eyebrow}>{WORKS_INTRO.eyebrow}</p>
                <h2 className={styles.worksHeading}>{WORKS_INTRO.title}</h2>
              </div>
              <Link href="/portfolio" className={styles.worksAllLink}>
                查看全部作品 →
              </Link>
            </div>
            <WorksWall items={worksPreview} />
            <p className={styles.worksNote}>作品封面陆续上线中，完整作品墙持续更新。</p>
          </div>
        </section>

        <section id="events" className={styles.events}>
          <div className={styles.eventsInner}>
            <EventsSection eyebrow={EVENTS_INTRO.eyebrow} heading={EVENTS_INTRO.title} events={PAST_EVENTS} tone="past" />
            <EventsSection eyebrow={UPCOMING_EVENTS_INTRO.eyebrow} heading={UPCOMING_EVENTS_INTRO.title} events={UPCOMING_EVENTS} tone="upcoming" />
          </div>
        </section>

        <ManifestoSection />

        <JoinReasons />

        <MemberHighlights />

        <section id="join" className={styles.joinSection}>
          <div className={styles.joinInner}>
            <p className={styles.joinEyebrow}>{JOIN_SECTION.eyebrow}</p>
            <h2 className={styles.joinHeading}>{JOIN_SECTION.title}</h2>
            <p className={styles.joinDescription}>{JOIN_SECTION.description}</p>
            <div className={styles.joinCta}>
              <RecruitmentCta variant="onRed" />
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
