import { JOIN_REASONS, WHY_INTRO } from "../lib/site-content";
import styles from "./JoinReasons.module.css";

// 加入理由 —— 设计基准《landing 招新.dc.html》`#why`「Your First Year」
// 编号时间线（虚线连接 4 个步骤，最后一步实心强调）。组件名沿用既有导出
// `JoinReasons`（同一符号被首页 `page.tsx` 与 `/join` `join/page.tsx` 两处
// 引用，改名需同步两处，收口视觉不做无谓重命名）。
//
// `variant="section"`：首页 `#why` 完整区块（含 eyebrow/heading/说明/收尾语，
// 独立 `<section>` + 米色底）。
// `variant="embedded"`：嵌入 `/join` 页自身的区块容器内，只渲染时间线本体，
// 不重复渲染 heading（该页已有自己的 `<h1>加入我们</h1>`）。
interface JoinReasonsProps {
  variant?: "section" | "embedded";
}

function Timeline(): React.ReactElement {
  return (
    <div className={styles.timeline}>
      <div className={styles.timelineLine} aria-hidden="true" />
      {JOIN_REASONS.map((step, index) => {
        const isLast = index === JOIN_REASONS.length - 1;
        return (
          <div key={step.id} className={styles.step}>
            <div className={isLast ? `${styles.stepIndex} ${styles.stepIndexActive}` : styles.stepIndex}>
              {String(index + 1).padStart(2, "0")}
            </div>
            <div className={styles.stepBody}>
              <h3 className={styles.stepTitle}>{step.title}</h3>
              <p className={styles.stepDescription}>{step.description}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function JoinReasons({ variant = "section" }: JoinReasonsProps): React.ReactElement {
  if (variant === "embedded") {
    return <Timeline />;
  }

  return (
    <section id="why" className={styles.section}>
      <div className={styles.inner}>
        <div className={styles.intro}>
          <p className={styles.eyebrow}>{WHY_INTRO.eyebrow}</p>
          <h2 className={styles.heading}>{WHY_INTRO.title}</h2>
          <p className={styles.description}>{WHY_INTRO.description}</p>
        </div>

        <Timeline />

        <div className={styles.outro}>
          <p className={styles.outroLead}>{WHY_INTRO.outroLead}</p>
          <p className={styles.outroSub}>{WHY_INTRO.outroSub}</p>
        </div>
      </div>
    </section>
  );
}
