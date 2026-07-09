import RecruitmentCta from "../../components/RecruitmentCta";
import SiteFooter from "../../components/SiteFooter";
import SiteNav from "../../components/SiteNav";
import { JOIN_REASONS } from "../../lib/site-content";
import styles from "./join.module.css";

// 加入我们页 —— 任务卡 T40 交付物 + 《架构》§4.4 STOP 点核心落点。
//
// 硬边界（不得违反）：本页**只展示信息 + 两个外链跳转**（`RecruitmentCta`
// 组件），不含任何 `<input>`/`<textarea>`/`<select>`/`<form>` 等表单字段——
// 报名表单本体是飞书原生表单，姓名/照片/签字等字段全部在飞书里，本页不得
// 重新实现同类字段。如果后续维护者发现自己在这个文件（或其引用的组件）里
// 添加姓名/照片/签字之类的输入组件，说明已经违反本卡 STOP 点，应立即停手
// 改回"仅外链跳转"。
export default function JoinPage(): React.ReactElement {
  return (
    <>
      <SiteNav />
      <main>
        <section className={styles.header}>
          <div className={styles.headerInner}>
            <h1 className={styles.title}>加入我们</h1>
            <p className={styles.description}>
              中心传媒中心欢迎对摄影/视频创作感兴趣的同学加入，从零基础到能独立产出，我们提供系统化的培养与真实项目练手机会。
            </p>
          </div>
        </section>

        <section className={styles.reasonsSection}>
          <div className={styles.reasonsInner}>
            <ul className={styles.reasonsList}>
              {JOIN_REASONS.map((reason) => (
                <li key={reason.id} className={styles.reasonItem}>
                  <span className={styles.reasonTitle}>{reason.title}</span>
                  <span className={styles.reasonDescription}>{reason.description}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className={styles.ctaSection}>
          <div className={styles.ctaInner}>
            <h2 className={styles.ctaHeading}>两种加入方式</h2>
            <RecruitmentCta />
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
