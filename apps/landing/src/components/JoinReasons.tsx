import { JOIN_REASONS } from "../lib/site-content";
import styles from "./JoinReasons.module.css";

// 加入理由 —— frontend-logic-design 诊断结论第4点：把前面作品墙/成员风采
// 展示的隐性证据转成结构化论点，为紧随其后的招新 CTA 铺垫说服逻辑。
export default function JoinReasons(): React.ReactElement {
  return (
    <section className={styles.section}>
      <div className={styles.inner}>
        <h2 className={styles.heading}>为什么加入我们</h2>
        <div className={styles.grid}>
          {JOIN_REASONS.map((reason, index) => (
            <div key={reason.id} className={styles.card}>
              <span className={styles.index}>{String(index + 1).padStart(2, "0")}</span>
              <h3 className={styles.cardTitle}>{reason.title}</h3>
              <p className={styles.cardDescription}>{reason.description}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
