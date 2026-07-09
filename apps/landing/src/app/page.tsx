"use client";

// 首页 —— 任务卡 T40 交付物。转化路径信息流顺序（frontend-logic-design 诊断
// 结论）：Hero(建立认知) → 职能介绍 → 作品墙预览(最强说服物料，紧跟 Hero)
// → 往期活动/成员风采(降低陌生人加入的社交风险感知) → 加入理由(把隐性证据
// 转成结构化论点) → 招新 CTA(全页唯一决策点) → 活动预告(次级钩子，给还在
// 犹豫的访客一个"先来看看"的低门槛选项)。
import Link from "next/link";
import DepartmentsSection from "../components/DepartmentsSection";
import EventsSection from "../components/EventsSection";
import Hero from "../components/Hero";
import JoinReasons from "../components/JoinReasons";
import MemberHighlights from "../components/MemberHighlights";
import PortfolioWall from "../components/PortfolioWall";
import RecruitmentCta from "../components/RecruitmentCta";
import SiteFooter from "../components/SiteFooter";
import SiteNav from "../components/SiteNav";
import { PAST_EVENTS, UPCOMING_EVENTS } from "../lib/site-content";
import { usePortfolioItems } from "../lib/use-portfolio-items";
import styles from "./page.module.css";

const PORTFOLIO_PREVIEW_LIMIT = 3;

export default function HomePage(): React.ReactElement {
  const { items, loading, error } = usePortfolioItems(PORTFOLIO_PREVIEW_LIMIT);

  return (
    <>
      <SiteNav />
      <main>
        <Hero />
        <DepartmentsSection />

        <section id="portfolio-preview" className={styles.section}>
          <div className={styles.sectionInner}>
            <div className={styles.sectionHeader}>
              <h2 className={styles.sectionHeading}>作品墙</h2>
              <Link href="/portfolio" className={styles.sectionLink}>
                查看全部作品 →
              </Link>
            </div>
            {loading ? (
              <p className={styles.stateText}>作品加载中…</p>
            ) : error ? (
              <p className={styles.stateText}>作品墙暂时加载失败，请稍后再试。</p>
            ) : (
              <PortfolioWall items={items} variant="preview" />
            )}
          </div>
        </section>

        <EventsSection id="events" heading="往期活动" events={PAST_EVENTS} tone="past" />
        <MemberHighlights />
        <JoinReasons />

        <section className={styles.ctaSection}>
          <div className={styles.sectionInner}>
            <h2 className={styles.ctaHeading}>准备好加入了吗？</h2>
            <RecruitmentCta />
          </div>
        </section>

        <EventsSection heading="活动预告" events={UPCOMING_EVENTS} tone="upcoming" />
      </main>
      <SiteFooter />
    </>
  );
}
