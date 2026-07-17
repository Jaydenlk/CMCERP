import type { EventItem } from "../lib/site-content";
import styles from "./EventsSection.module.css";

interface EventsSectionProps {
  id?: string;
  eyebrow?: string;
  heading: string;
  events: EventItem[];
  /**
   * `past`：设计基准《landing 招新.dc.html》`#events` 卡片样式（图 + 标题 +
   * 一句话概述，不展示日期/地点徽标）。
   * `upcoming`：设计稿没有对应区块（本卡披露的既有内容延续，见
   * `DELIVERY-WAVEG-LANDING.md`），保留日期/地点徽标以传递可执行信息，
   * 视觉权重弱于 past 卡片，避免喧宾夺主。
   */
  tone?: "past" | "upcoming";
}

export default function EventsSection({ id, eyebrow, heading, events, tone = "past" }: EventsSectionProps): React.ReactElement {
  return (
    <div id={id} className={tone === "past" ? styles.block : styles.blockUpcoming}>
      {eyebrow ? <p className={styles.eyebrow}>{eyebrow}</p> : null}
      <h2 className={tone === "past" ? styles.heading : styles.headingUpcoming}>{heading}</h2>
      <div className={tone === "past" ? styles.list : styles.listUpcoming}>
        {events.map((event) => (
          <article key={event.id} className={tone === "past" ? styles.card : styles.cardUpcoming}>
            {tone === "past" ? (
              <div className={styles.cardArt} role="img" aria-label={`${event.title}（活动影像即将上线）`}>
                {/* 相机图标（无对角断裂线）= "诚实占位"，区别于真实图片加载
                    失败态（`PortfolioImage.tsx` 的断裂图标），见
                    `WorksWall.tsx` 同一处置的头注释。 */}
                <svg className={styles.cardArtIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path d="M4 8h3l1.6-2h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" />
                  <circle cx="12" cy="13.5" r="3.4" />
                </svg>
              </div>
            ) : (
              <span className={styles.badgeUpcoming}>{event.date}</span>
            )}
            <h3 className={tone === "past" ? styles.cardTitle : styles.cardTitleUpcoming}>{event.title}</h3>
            {tone === "upcoming" ? <p className={styles.cardLocation}>{event.location}</p> : null}
            <p className={tone === "past" ? styles.cardSummary : styles.cardSummaryUpcoming}>{event.summary}</p>
          </article>
        ))}
      </div>
    </div>
  );
}
