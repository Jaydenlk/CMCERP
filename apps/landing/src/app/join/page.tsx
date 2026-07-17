import JoinReasons from "../../components/JoinReasons";
import RecruitmentCta from "../../components/RecruitmentCta";
import SiteFooter from "../../components/SiteFooter";
import SiteNav from "../../components/SiteNav";
import { CENTER_INTRO } from "../../lib/site-content";
import styles from "./join.module.css";

// 加入我们页 —— 任务卡 T40 交付物 + 《架构》§4.4 STOP 点核心落点（本卡未改动
// 该边界，仅视觉收口）。
//
// 硬边界（不得违反）：本页**只展示信息 + 两个外链跳转**（`RecruitmentCta`
// 组件），不含任何 `<input>`/`<textarea>`/`<select>`/`<form>` 等表单字段——
// 报名表单本体是飞书原生表单，姓名/照片/签字等字段全部在飞书里，本页不得
// 重新实现同类字段。如果后续维护者发现自己在这个文件（或其引用的组件）里
// 添加姓名/照片/签字之类的输入组件，说明已经违反本卡 STOP 点，应立即停手
// 改回"仅外链跳转"。
//
// 视觉：复用首页 `#why`「Your First Year」时间线内容（`JoinReasons`
// `variant="embedded"`），与首页保持同一套加入理由叙事，不重复发明第二套
// 文案（最简代码原则）。
export default function JoinPage(): React.ReactElement {
  return (
    <>
      <SiteNav />
      <main>
        <section className={styles.header}>
          <div className={styles.headerInner}>
            <p className={styles.eyebrow}>Join Us · 26 届招新</p>
            <h1 className={styles.title}>加入我们</h1>
            <p className={styles.description}>{CENTER_INTRO.description}</p>
          </div>
        </section>

        <section className={styles.reasonsSection}>
          <div className={styles.reasonsInner}>
            <JoinReasons variant="embedded" />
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
