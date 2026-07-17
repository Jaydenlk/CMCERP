import { DEPARTMENTS, DEPARTMENTS_INTRO, type Department } from "../lib/site-content";
import VideoPlayTrigger from "./VideoPlayTrigger";
import styles from "./DepartmentsSection.module.css";

// 部门介绍 —— 设计基准《landing 招新.dc.html》`#depts`：两张大卡片，底部渐变
// 遮罩压字，标签 chip 罗列职能关键词。真实部门代表作图片素材未交付前，用
// 与品牌 token 同源的场景光渐变 + 图标占位（同 Hero 的"诚实占位"处置，见
// `Hero.tsx` 头注释），不盗用/编造网络图片冒充部门真实作品。
function DepartmentIcon({ kind }: { kind: Department["kind"] }): React.ReactElement {
  if (kind === "video") {
    return (
      <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2.5" y="6" width="13" height="12" rx="2.5" />
        <path d="M15.5 10.2 L21 7.5 V16.5 L15.5 13.8" />
      </svg>
    );
  }
  return (
    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 8h3l1.6-2h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" />
      <circle cx="12" cy="13.5" r="3.6" />
    </svg>
  );
}

export default function DepartmentsSection(): React.ReactElement {
  return (
    <section id="depts" className={styles.section}>
      <div className={styles.inner}>
        <div className={styles.intro}>
          <p className={styles.eyebrow}>{DEPARTMENTS_INTRO.eyebrow}</p>
          <h2 className={styles.heading}>{DEPARTMENTS_INTRO.title}</h2>
          <p className={styles.description}>{DEPARTMENTS_INTRO.description}</p>
        </div>
        <div className={styles.grid}>
          {DEPARTMENTS.map((dept) => (
            <article
              key={dept.id}
              className={`${styles.card} ${dept.kind === "video" ? styles.card_video : styles.card_photo}`}
            >
              <div className={styles.cardArt} aria-hidden="true">
                <DepartmentIcon kind={dept.kind} />
              </div>
              <div className={styles.cardScrim} aria-hidden="true" />
              {dept.kind === "video" ? (
                <VideoPlayTrigger label={`播放${dept.name}预告片`} />
              ) : null}
              <div className={styles.cardBody}>
                <div className={styles.cardCode}>
                  {dept.name} · {dept.code}
                </div>
                <h3 className={styles.cardTitle}>{dept.tagline}</h3>
                <p className={styles.cardDescription}>{dept.description}</p>
                <ul className={styles.tagList}>
                  {dept.tags.map((tag) => (
                    <li key={tag} className={styles.tag}>
                      {tag}
                    </li>
                  ))}
                </ul>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
