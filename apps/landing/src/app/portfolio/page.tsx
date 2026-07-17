"use client";

// 作品墙完整页 —— 任务卡 T40 交付物，B-LANDING 接线后经
// `src/app/api/knowledge/items/route.ts`（服务端代理，物理路径未更名）取真实
// `GET /public/works` 数据（PUB-1 D2 拍板"作品=Project"，`docs/17a`）。
import Link from "next/link";
import PortfolioWall from "../../components/PortfolioWall";
import SiteFooter from "../../components/SiteFooter";
import SiteNav from "../../components/SiteNav";
import { usePortfolioItems } from "../../lib/use-portfolio-items";
import styles from "./portfolio.module.css";

export default function PortfolioPage(): React.ReactElement {
  const { items, loading, error } = usePortfolioItems();

  return (
    <>
      <SiteNav />
      <main>
        <section className={styles.header}>
          <div className={styles.headerInner}>
            <p className={styles.eyebrow}>作品墙 · 全部作品</p>
            <h1 className={styles.title}>我们拍过的浙理</h1>
            <p className={styles.description}>
              摄影部与视频部历年产出的活动记录、宣传片与创意作品，均来自真实校园活动的第一手拍摄与剪辑。
            </p>
          </div>
        </section>

        <section className={styles.gridSection}>
          <div className={styles.gridInner}>
            {loading ? (
              <p className={styles.stateText}>作品加载中…</p>
            ) : error ? (
              <p className={styles.stateText}>作品墙暂时加载失败，请稍后再试。</p>
            ) : (
              <PortfolioWall items={items} variant="full" />
            )}
          </div>
        </section>

        <section className={styles.ctaSection}>
          <p className={styles.ctaText}>喜欢我们的作品？加入我们，一起创作更多。</p>
          <Link href="/join" className={styles.ctaLink}>
            了解如何加入 →
          </Link>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
