import Link from "next/link";
import { CENTER_INTRO } from "../lib/site-content";
import styles from "./Hero.module.css";

// 设计稿标题在"把青春，"后手动换行（`<br>`），大字号下若不显式换行，浏览器
// 会在"作品"两字中间断行，破坏词组完整性——按逗号切分后插入 <br>，忠实还原
// 设计稿的断行位置。
const [taglineLead, taglineRest] = CENTER_INTRO.tagline.split("，");

// Hero 区 —— 设计基准《landing 招新.dc.html》`#home`：全屏首屏，暖调场景光
// 替代真实活动大图（**披露**：设计稿要的是"主视觉大图（大型活动/人像/舞台）"
// 真实照片，但当前无可用的真实团队摄影素材可用——本卡按《纪律》反屎山铁律
// 不编造/盗用网络图片冒充"MediaHub 真实拍摄"，改用与品牌 token 同源的暖色
// 场景光渐变+镜头光环装饰，诚实呈现"未接入真实主视觉"这一状态，视觉基调仍
// 忠于设计稿的暗角+暖光气质。待真实活动大图交付后，只需替换 `.scene` 背景层
// 为 `<img>`，不影响文案/排版结构）。
//
// frontend-logic-design 诊断结论：3 秒内建立"这是谁"的认知，首屏必须回答
// "中心是谁+做什么"，不承载招新 CTA 作为唯一主按钮（次要动作"看作品"下沉，
// 主按钮"加入我们"仍保留——延续原实现的转化路径判断，只是改用设计稿文案）。
export default function Hero(): React.ReactElement {
  return (
    <header id="home" className={styles.hero}>
      <div id="hero-top-sentinel" className={styles.sentinel} />
      <div className={styles.scene} aria-hidden="true">
        <span className={styles.sceneRing} />
        <span className={styles.sceneRingSmall} />
      </div>
      <div className={styles.scrim} aria-hidden="true" />
      <div className={styles.inner}>
        <div className={styles.wordmark}>MediaHub</div>
        <p className={styles.eyebrow}>{CENTER_INTRO.name}</p>
        <h1 className={styles.title}>
          {taglineLead}，<br />
          {taglineRest}
        </h1>
        <p className={styles.description}>{CENTER_INTRO.description}</p>
        <div className={styles.actions}>
          <Link href="/join" className={styles.primaryAction}>
            加入我们 →
          </Link>
          <Link href="/#works" className={styles.secondaryAction}>
            看作品 ↓
          </Link>
        </div>
      </div>
      <div className={styles.scrollCue} aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 5v14M6 13l6 6 6-6" />
        </svg>
      </div>
    </header>
  );
}
