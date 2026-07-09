import Link from "next/link";
import { CENTER_INTRO } from "../lib/site-content";
import styles from "./Hero.module.css";

// Hero 区 —— frontend-logic-design 诊断结论：3 秒内建立"这是谁"的认知，
// 首屏必须回答"中心是谁+做什么"，不承载招新 CTA（CTA 留到用户看完作品墙/
// 加入理由后再出现，避免第一屏就推销造成距离感）。
export default function Hero(): React.ReactElement {
  return (
    <section className={styles.hero}>
      <div className={styles.inner}>
        <p className={styles.eyebrow}>{CENTER_INTRO.name}</p>
        <h1 className={styles.title}>{CENTER_INTRO.tagline}</h1>
        <p className={styles.description}>{CENTER_INTRO.description}</p>
        <div className={styles.actions}>
          <Link href="/portfolio" className={styles.primaryAction}>
            看看我们的作品
          </Link>
          <Link href="/join" className={styles.secondaryAction}>
            了解加入方式
          </Link>
        </div>
      </div>
    </section>
  );
}
