import { MANIFESTO } from "../lib/site-content";
import styles from "./ManifestoSection.module.css";

// 宣言区 —— 设计基准《landing 招新.dc.html》深色区块（无 id，纯情绪过渡，
// 承上 `#events`"我们在场" 启下 `#why`"你的第一年"）。文案逐句取自设计稿，
// 不自创风格。
export default function ManifestoSection(): React.ReactElement {
  return (
    <section className={styles.section}>
      <div className={styles.inner}>
        <p className={styles.eyebrow}>{MANIFESTO.eyebrow}</p>
        <p className={styles.title}>
          {MANIFESTO.titleLead}
          <br />
          {MANIFESTO.titleRest}
          <span className={styles.titleEmphasis}>{MANIFESTO.titleEmphasis}</span>
          {MANIFESTO.titleEnd}
        </p>
        <p className={styles.body}>{MANIFESTO.body}</p>
        <div className={styles.points}>
          {MANIFESTO.points.map((point) => (
            <div key={point.id} className={styles.point}>
              <div className={styles.pointTitle}>{point.title}</div>
              <div className={styles.pointDescription}>{point.description}</div>
            </div>
          ))}
        </div>
        <p className={styles.closing}>
          {MANIFESTO.closingLead}
          <span className={styles.closingEmphasis}>{MANIFESTO.closingEmphasis}</span>
          ，
        </p>
        <p className={styles.closingScript}>{MANIFESTO.closingScript}</p>
      </div>
    </section>
  );
}
