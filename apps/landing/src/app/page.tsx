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
// 无需 "use client"：本页不再直接调用任何 hook（原 `usePortfolioItems`
// 调用已按"#works 特殊处置"移出首页，见 `WorksWall` 组件与下方 TODO
// 注释），保持服务端组件默认值；`SiteNav`/`VideoPlayTrigger` 等交互子组件
// 各自声明自己的 "use client" 边界。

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
import WorksWall from "../components/WorksWall";
import styles from "./page.module.css";

export default function HomePage(): React.ReactElement {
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
            {/* TODO(works-cover 后端)：`/public/works` 补上封面 URL 字段后，
                在此发起真实 fetch，把结果传给 `<WorksWall items={...} />`
                替换当前的诚实占位态；在此之前不接入 mock/stock 图片
                （见 `lib/works-preview-types.ts` 头注释）。 */}
            <WorksWall />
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
